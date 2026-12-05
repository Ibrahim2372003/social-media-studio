# Publishing Engine (Phase 5)

The publishing engine turns one pinned post version into deliveries: one
**Delivery** per target platform, each with its own state machine, attempt
history and platform idempotency key. A failure on one destination never
changes another destination's state.

## API

All endpoints require a bearer access token and are scoped to the token's
user. Swagger documents them under `publishing` and `deliveries`.

| Endpoint                         | Purpose                                                     |
| -------------------------------- | ----------------------------------------------------------- |
| `POST /posts/:id/publish`        | Publish the post's current version to its target platforms  |
| `GET /posts/:id/deliveries`      | List a post's deliveries, newest first                      |
| `GET /deliveries/:id`            | One delivery with its full attempt history                  |
| `POST /deliveries/:id/retry`     | Run the next attempt now (from `RETRY_WAITING` or `FAILED`) |
| `POST /deliveries/:id/reconcile` | Resolve an ambiguous outcome with an idempotent retry       |

`POST /posts/:id/publish` requires an `Idempotency-Key` header (1-200
characters). The post must be `READY`, `APPROVED` or `SCHEDULED`.

Pressing Publish now again on a version whose deliveries failed runs a new
attempt on those same deliveries and keeps their platform idempotency keys, so
a retry can never become a second post on the platform. A version that is
already fully published is replayed from the stored idempotency record instead
of being sent again.

## Delivery states

```text
PENDING -> IN_PROGRESS -> PUBLISHED
```

Failure branches out of `IN_PROGRESS`:

- `RETRY_WAITING`: transient error or rate limit. `nextRetryAt` honors the
  platform's `Retry-After` when present, otherwise bounded exponential
  backoff with jitter (30s, 60s, 120s, ... capped at 15 minutes). The Phase 6
  worker runs due retries ([worker.md](worker.md)); `POST /deliveries/:id/retry` runs one now.
- `FAILED`: permanent error, or the retry budget (`PUBLISH_MAX_ATTEMPTS`,
  default 5) ran out. A manual retry is still possible while budget remains.
- `RECONCILIATION_REQUIRED`: ambiguous outcome (timeout, or a platform error
  after the post may have been stored). Never blindly republished:
  `POST /deliveries/:id/reconcile` resends the SAME platform idempotency
  key, so the platform deduplicates if it stored the post.
- `CANCELLED`: reserved for user action.

Every attempt is persisted as a `PublishAttempt` (outcome class, HTTP
status, platform error code, summary, `Retry-After` seconds, start/finish
timestamps), so a failed delivery explains what happened and what comes
next. A crash between the platform call and the state write leaves a
delivery in `IN_PROGRESS`; the worker recovers those ([worker.md](worker.md)).

## SocialPublisher

`apps/api/src/publishing/publisher.ts` defines the platform-independent
interface (master plan 9.1): `publish(request)` returns a normalized
`PublishOutcome` (`PUBLISHED`, `RATE_LIMITED`, `TRANSIENT_ERROR`,
`PERMANENT_ERROR`, `AMBIGUOUS`). The first implementation,
`MockPlatformPublisher`, talks HTTP to `apps/mock-platform` exactly the way
a real platform adapter will. A `PublisherRegistry` maps each target
platform to its publisher; real adapters join the registry later without
touching the engine. `TelegramPublisher` is the first real one ([telegram.md](telegram.md)).

Classification policy in the mock adapter: 2xx with a post id is published
(a 200 is the platform deduplicating a retry); 429 is rate-limited and
honors `Retry-After`; a retryable 5xx is transient; timeouts and other 5xx
are ambiguous; other 4xx are permanent.

## Idempotency

Two levels, both backed by PostgreSQL constraints:

1. **API level.** The client's `Idempotency-Key` is stored per user with a
   SHA-256 hash of the request (post, version, platforms). Same key and same
   payload replays the stored response without publishing again. Same key
   with a different payload returns 409. Concurrent duplicates race on the
   unique `(userId, key)` constraint: the loser waits for the winner's
   stored response instead of publishing twice. Retention: 24 hours
   (`IDEMPOTENCY_TTL_HOURS`); expired keys are treated as fresh.
2. **Platform level.** Each delivery sends its own stable key
   (`<client key>:<platform>`) to the platform. Retries and reconciliation
   resend it, and the mock platform deduplicates by key, so a retry can
   never create a second remote post for one delivery.

A partial unique index on `(postVersionId, platform)` over the active
states blocks two concurrent publish requests (different keys) from
creating duplicate deliveries for the same destination.

There is no claim of exactly-once external delivery: network failures can
leave the outcome unknown, which is exactly what
`RECONCILIATION_REQUIRED` is for.

## Republishing

Publishing skips platforms that already have a `PUBLISHED` delivery for the
current version, so a failed destination can be republished alone. When
every target platform is published, another publish of the same version
returns 409. Editing a post creates a new version, which publishes fresh
deliveries.

## Configuration

| Variable                 | Default                 | Purpose                            |
| ------------------------ | ----------------------- | ---------------------------------- |
| `MOCK_PLATFORM_BASE_URL` | `http://localhost:4100` | Where the mock adapter publishes   |
| `MOCK_PLATFORM_TOKEN`    | `dev-mock-token`        | Bearer token for the mock platform |
| `PUBLISH_TIMEOUT_MS`     | `5000`                  | Timeout for one platform call      |
| `PUBLISH_MAX_ATTEMPTS`   | `5`                     | Attempt budget per delivery        |
| `IDEMPOTENCY_TTL_HOURS`  | `24`                    | Retention of API idempotency keys  |

The defaults are local-development placeholders that match the mock
platform's own defaults; production deployments must set real values.

## Tests

- `delivery-rules.spec.ts`: outcome classification, backoff, state
  decisions, retry budget (pure, no database).
- `mock-platform.publisher.spec.ts`: the adapter over real HTTP against a
  stub implementing the documented mock contract: success, idempotent
  replay, rate limit with `Retry-After`, temporary/permanent failure,
  ambiguous 500, timeout, malformed success, connection failure.
- `test/publishing.e2e-spec.ts` (database-backed, scripted publishers):
  publish per destination, attempts persisted, idempotent replay, key
  conflict on changed payload, concurrent duplicate requests, ownership
  boundaries, permanent/transient/rate-limit/ambiguous handling, manual
  retry, reconciliation, partial republish, delivery listing.
