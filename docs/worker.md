# Scheduling and Worker (Phase 6)

The worker is a second process that runs the publishing engine in the
background: scheduled posts, delayed retries and crash recovery. It lives in
`apps/api/src/worker` and shares Prisma and the engine with the API, so both
processes follow exactly the same delivery rules.

## Running it

```bash
npm run infra:up          # PostgreSQL and Redis
npm run db:deploy
npm run dev:mock          # mock platform, in another terminal
npm run dev:worker        # worker in watch mode
# production-style: npm run build && npm run start:worker --workspace @studio/api
```

`REDIS_URL` is required by the worker. The API does not use Redis at all.

## When the worker cannot run: the inline scheduler

Render's free plan has no background workers and the worker needs Redis. On a
host like that, set `INLINE_SCHEDULER=1` on the API. It runs the same sweep
inside the API process every `INLINE_SCHEDULER_INTERVAL_MS` (default 60000) and
then executes the due deliveries inline through the shared `DeliveryExecutor`.
The database half of the sweep lives in `DeliverySweepService`, which both
processes use, so the rules are identical.

Differences from the worker:

- No Redis and no queue: each tick reads PostgreSQL for work that is due now.
- Timing follows the process. A free instance sleeps after 15 minutes without
  traffic, so a scheduled post goes out on the first tick after the next
  request wakes the service, not at the minute it was due. The worker publishes
  within one sweep interval.
- One tick runs at most 10 deliveries, so a backlog never stalls a request.

Leave it off (`INLINE_SCHEDULER` unset) wherever a real worker runs. Two
sweepers are safe because every step is idempotent, but the queue is the better
tool when it is available.

## Division of labour

| Piece               | Job                                                                |
| ------------------- | ------------------------------------------------------------------ |
| PostgreSQL          | Source of truth for deliveries, attempts, schedule and leases      |
| Redis / BullMQ      | Carries jobs with only a delivery id, applies the delay            |
| `DeliveryScheduler` | Periodic sweep: schedule due posts, recover crashes, enqueue jobs  |
| `DeliveryRunner`    | Handles one job: claim the delivery, run an attempt, or skip/defer |
| `DeliveryExecutor`  | Atomic claim and one attempt; shared with the API                  |

A job never decides anything. It means "look at delivery X". The runner
reads the delivery from PostgreSQL and acts on what it finds there.

## Scheduling workflow

Every sweep (default every 15 s, `WORKER_SWEEP_INTERVAL_MS`):

1. **Due posts.** `SCHEDULED` posts with `scheduledAt <= now` get one `PENDING`
   delivery per target platform for the post's current version. The platform
   idempotency key is derived from the version (`scheduled-<versionId>:<platform>`),
   so two workers racing on the same post create each delivery once.
2. **Recovery.** See below.
3. **Enqueue.** `PENDING` and `RETRY_WAITING` deliveries that are due before
   the next sweep get a BullMQ job with `delay = nextRetryAt - now`.

Deliveries are created at due time, not when the post is scheduled. A user
can edit, unschedule or archive a scheduled post at any time, and creating
deliveries early would leave stale ones behind. The cost is up to one sweep
interval of latency for a scheduled publish. The post stays `SCHEDULED`
(there is no `PUBLISHED` post status); its deliveries carry the outcome.

## Duplicate jobs and concurrent workers

The first step of every attempt is one atomic update:

```sql
UPDATE "Delivery" SET state = 'IN_PROGRESS', "leaseExpiresAt" = ...
WHERE id = $1 AND state IN ('PENDING', 'RETRY_WAITING')
  AND ("nextRetryAt" IS NULL OR "nextRetryAt" <= now())
```

Only the caller that changes one row owns the attempt. A duplicate job, a
second worker, or a manual `POST /deliveries/:id/retry` racing a queued job
all see zero changed rows and do nothing. `POST /posts/:id/publish`,
retry and reconcile in the API use the same claim.

Job ids are deterministic (`delivery-<id>-<attempts>-<dueAt>`), so asking for
the same work twice while the job exists is also a no-op in Redis.

## Retries and Retry-After

Attempt outcomes and backoff are the Phase 5 rules ([publishing.md](publishing.md)).
The worker adds timing: a `RATE_LIMITED` outcome stores
`nextRetryAt = now + Retry-After` (capped at one hour), and the worker never
runs the delivery earlier. A job that fires early (clock skew, early wake) is
put back in the queue with the remaining delay instead of publishing.

`RECONCILIATION_REQUIRED` deliveries are not picked up by the worker. An
ambiguous outcome still needs the explicit, idempotent
`POST /deliveries/:id/reconcile`.

## Restarts and crashes

An attempt holds a lease (`leaseExpiresAt`, `WORKER_LEASE_SECONDS`, default
120 s, keep it well above `PUBLISH_TIMEOUT_MS`). If the process dies between
claiming and writing the result, the delivery stays `IN_PROGRESS` and the
lease runs out. The next sweep, from any worker, then:

1. records an `AMBIGUOUS` attempt ("the worker stopped during this attempt"),
2. moves the delivery to `RETRY_WAITING` with `nextRetryAt = now`,
3. lets the normal retry run. It resends the **same platform idempotency
   key**, so if the platform had stored the post it answers with a
   deduplicated replay and no second post is created.

If the attempt budget is already used up, the delivery becomes `FAILED`.

On startup the worker sweeps immediately, so a restart picks up everything
that was due while it was down. If Redis loses its data, the next sweep
re-enqueues all due deliveries from PostgreSQL. If Redis is unreachable, the
sweep logs an error and tries again next interval; deliveries wait in
PostgreSQL.

## Configuration

| Variable                       | Default | Purpose                                         |
| ------------------------------ | ------- | ----------------------------------------------- |
| `REDIS_URL`                    | none    | Redis connection, required by the worker        |
| `WORKER_CONCURRENCY`           | `5`     | Jobs processed in parallel                      |
| `WORKER_SWEEP_INTERVAL_MS`     | `15000` | Sweep interval and enqueue lookahead            |
| `WORKER_LEASE_SECONDS`         | `120`   | Time before a running attempt counts as crashed |
| `INLINE_SCHEDULER`             | unset   | `1` runs the sweep inside the API, no worker    |
| `INLINE_SCHEDULER_INTERVAL_MS` | `60000` | How often the inline scheduler ticks            |

## Limits

- No exactly-once claim. Delivery is at-least-once to the platform, made safe
  by the per-delivery idempotency key (see [publishing.md](publishing.md)).
- A scheduled publish can be late by up to one sweep interval.
- If an attempt legitimately runs longer than the lease, a sweep may treat it
  as crashed. The unique `(deliveryId, number)` attempt row decides the race
  and the platform key prevents a duplicate post, but keep the lease above the
  platform timeout.
- One worker is enough for now. Several are safe because of the atomic claim.
- No health endpoint or metrics yet.

## Tests

- `src/worker/worker-rules.spec.ts`: job ids and delays.
- `src/publishing/inline-scheduler.service.spec.ts`: the inline scheduler's
  tick, its off switch, a failing delivery, a lost claim and overlapping ticks.
- `test/worker.e2e-spec.ts` (PostgreSQL, scripted publishers, fake queue):
  scheduling, early and racing sweeps, duplicate jobs, `Retry-After`,
  early-job deferral, retry completion, ambiguous outcomes, crash recovery
  (expired lease, live lease, racing sweeps, exhausted budget).
- `test/worker-queue.e2e-spec.ts` (needs `REDIS_URL`, skipped otherwise):
  delivery of id-only jobs, delayed jobs, duplicate job ids, restart pickup.
