# Implementation Backlog

Ordered by the roadmap in [master-plan.md](master-plan.md). Work one small slice at a time; run checks before moving on.

## Phase 1, Foundation (implemented, in review)

1. npm workspaces root with shared TypeScript config, ESLint and Prettier.
2. `apps/api`: NestJS skeleton with `/health`, validated env config, Pino logging, Swagger.
3. `docker-compose.yml` for PostgreSQL and Redis, plus `.env.example`.
4. `apps/web`: Vite + React + TypeScript + Tailwind + TanStack Query skeleton.
5. `apps/worker`: deferred until the first job type exists (Phase 6).
6. GitHub Actions: install, lint, typecheck, test.
7. README setup instructions. Docker Compose startup could not be verified in the authoring sandbox (no Docker daemon); verify locally.

## Phase 2, Database and auth (implemented, in review)

- Prisma init at the repo root (`prisma/`), User and RefreshToken models, first committed migration.
- Register, login, refresh (rotation with reuse detection revoking the token family), logout.
- Password hashing with argon2, `JwtAuthGuard` + `CurrentUser` ownership pattern (`GET /auth/me`), seed script.
- Tests: auth boundaries and token rotation (unit, mocked Prisma) plus database-backed e2e; CI applies the migrations to a clean PostgreSQL service before running the suite.

## Phase 3, Campaigns and posts (implemented, in review)

- Prisma models `Campaign`, `Post`, `PostVersion` with enums for status, platform and version source; second migration.
- Campaign CRUD with status filter, name search and pagination. Deleting a campaign keeps its posts.
- Post CRUD, `DRAFT / READY / SCHEDULED / ARCHIVED` states with a transition table, target platforms, scheduling input (future `scheduledAt`).
- Readiness rules when a post leaves DRAFT: non-empty content, at least one platform, per-platform character limits.
- Draft history: every content change appends an immutable `PostVersion`; restore appends a `RESTORED` version.
- AI-editing contract: `baseVersionId` on edit returns 409 if the post moved on. See [ai-editing-contract.md](ai-editing-contract.md).
- Tests: rule unit tests plus database-backed e2e (ownership, filters, pagination, status flow, history). API tests now run in band because suites share one database.

## Phase 4, Mock platform (implemented, in review)

- `apps/mock-platform`: standalone Express server implementing the mock social platform contract (`docs/mock-platform.md`).
- Publish endpoint with bearer auth, required `Idempotency-Key`, replay on retry and 409 on payload change.
- Deterministic scenarios via headers (no randomness): success, rate limit with `Retry-After`, temporary and permanent failures, delayed responses and ambiguous outcomes (500 to the client, post exists on lookup).
- Status lookup (`GET /v1/posts/:id`) and a `POST /test/reset` control for tests.
- HMAC-SHA256 signed `post.published` webhooks (`t=...,v1=...` scheme, single delivery attempt).
- Tests: unit (store, scenarios, signatures) plus HTTP e2e covering every endpoint and scenario, including a live webhook receiver.

## Phases 5-10

Tracked at the roadmap level in the master plan. Detailed tasks will be added here when each phase starts.

## Open decisions to resolve before their phase

- Rich-text editor evaluation (before Phase 9).
- Real AI provider: access, pricing, privacy, Arabic quality (before Phase 8).
- Scheduling recovery strategy details (Phase 6).
