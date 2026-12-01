# Mock Platform

`apps/mock-platform` is a standalone server that pretends to be a social
platform's publishing API. The publishing engine (Phase 5) talks to it exactly
the way it would talk to a real platform, so publishing, retries, rate limits
and webhooks can be developed and tested without real social accounts.

It is a development and testing tool, not a replacement for the production
adapter architecture: the real adapters implement the same `SocialPublisher`
interface against the real platforms.

- Deterministic: no random failures. Every scenario is selected explicitly per
  request, so a test always gets the outcome it asked for.
- Stateless storage: posts and idempotency keys live in memory. Restarting the
  server clears everything.
- Single-attempt webhooks: delivery failures are logged, not retried.

## Running it

```bash
npm run build --workspace @studio/mock-platform
npm run start --workspace @studio/mock-platform   # http://localhost:4100
```

Configuration (environment variables, with local-development defaults):

| Variable              | Default              | Purpose                               |
| --------------------- | -------------------- | ------------------------------------- |
| `MOCK_PLATFORM_PORT`  | `4100`               | Port to listen on                     |
| `MOCK_PLATFORM_TOKEN` | `dev-mock-token`     | Bearer token clients must send        |
| `MOCK_WEBHOOK_SECRET` | `dev-webhook-secret` | HMAC secret signing webhook callbacks |

## API contract

Base URL: `http://localhost:4100`. All endpoints except `GET /health` require
`Authorization: Bearer $MOCK_PLATFORM_TOKEN`. Errors share one envelope:

```json
{ "error": { "code": "RATE_LIMITED", "message": "...", "retryable": true } }
```

`retryable` tells the caller whether retrying the same request can succeed;
permanent failures (`false`) must not be retried unchanged.

### POST /v1/posts

Publishes a post.

Headers:

| Header                       | Required | Purpose                                           |
| ---------------------------- | -------- | ------------------------------------------------- |
| `Authorization`              | yes      | `Bearer $MOCK_PLATFORM_TOKEN`                     |
| `Idempotency-Key`            | yes      | 1-255 characters; deduplicates retries            |
| `X-Mock-Scenario`            | no       | Failure scenario (default `success`)              |
| `X-Mock-Delay-Ms`            | no       | Response delay for `delayed` (default 2500)       |
| `X-Mock-Retry-After-Seconds` | no       | `Retry-After` value for `rate-limit` (default 30) |
| `X-Mock-Webhook-Delay-Ms`    | no       | Webhook delivery delay (default 1000)             |

Body:

```json
{ "content": "post text, 1-4000 chars", "callbackUrl": "https://optional/webhook" }
```

Responses:

- `201 Created` — published. Body: `{ id, status: "PUBLISHED", content,
callbackUrl, idempotencyKey, createdAt, idempotentReplay: false }`.
- `200 OK` — idempotent replay: the same `Idempotency-Key` and payload were
  seen before. Same body shape with `idempotentReplay: true`; no new post.
- `400 VALIDATION_ERROR` — missing key, empty/oversized content, bad
  callbackUrl, malformed JSON.
- `400 UNKNOWN_SCENARIO` — the scenario header named an unknown scenario.
- `401 UNAUTHORIZED` — missing or wrong bearer token.
- `409 IDEMPOTENCY_CONFLICT` — the key was already used with a different
  payload. Not retryable; pick a new key.
- Scenario responses, see below.

### GET /v1/posts/:id

Status lookup: returns the post (`200`) or `404 NOT_FOUND`. This is the
reconciliation path after an ambiguous outcome.

### POST /test/reset

Clears all posts and idempotency keys. For tests only.

### GET /health

`{ "status": "ok", "service": "mock-platform" }`, no auth.

## Scenarios

Selected with `X-Mock-Scenario`; everything not listed behaves as `success`.

| Scenario            | Response                      | Effect                                                                                                                                |
| ------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `success`           | `201` / `200`                 | Normal publish / idempotent replay.                                                                                                   |
| `rate-limit`        | `429 RATE_LIMITED`            | Retryable. Sends `Retry-After` (header override).                                                                                     |
| `temporary-failure` | `503 TEMPORARY_FAILURE`       | Retryable; nothing is stored.                                                                                                         |
| `permanent-failure` | `422 PERMANENT_FAILURE`       | Final; nothing is stored.                                                                                                             |
| `ambiguous`         | `500 AMBIGUOUS_OUTCOME`       | The post IS stored (and its webhook fires), but the client sees a failure. Reconcile with status lookup or an idempotent retry.       |
| `delayed`           | `201` after `X-Mock-Delay-Ms` | Simulates a slow platform. Use a delay larger than the client timeout to test timeout handling: the client gives up, the post exists. |

Failures (`429`, `503`, `422`) happen before anything is stored, so a retry
with the same `Idempotency-Key` after them is a fresh publish, mirroring real
platform behavior.

## Webhooks

When a publish creates a new post with a `callbackUrl`, the server delivers
one `post.published` event after `X-Mock-Webhook-Delay-Ms` (default 1000 ms):

```http
POST <callbackUrl>
content-type: application/json
x-mock-event: post.published
x-mock-signature: t=1700000000,v1=<hex HMAC-SHA256>

{ "event": "post.published", "data": { "post": { ... } }, "sentAt": "..." }
```

The signature scheme follows `docs/master-plan.md` section 13: `v1` is
HMAC-SHA256 over `<t>.<raw request body>` with `MOCK_WEBHOOK_SECRET`.
Receivers must verify against the raw body, compare in constant time, reject
stale timestamps and deduplicate by event. `src/signature.ts` implements both
sides (`buildSignatureHeader` for sending, `verifySignature` for receivers and
tests). Delivery is attempted once; failures are logged, not retried.
