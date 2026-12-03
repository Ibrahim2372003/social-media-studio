# Social Media Studio

An AI-powered social media management platform: create campaigns, write and review posts with an AI writing assistant (Modern Standard Arabic, Egyptian Arabic, English, and mixed text), schedule them, and publish them reliably across platforms.

> **Status: Phase 17 (images on a post) in review.** The API has campaigns and posts with draft history on Prisma/PostgreSQL, JWT auth with refresh-token rotation, and a publishing engine with idempotency, per-destination deliveries, retries and reconciliation against the deterministic `apps/mock-platform`. A separate worker process (BullMQ on Redis) publishes scheduled posts, runs delayed retries and recovers after crashes. Telegram and LinkedIn are real publishing destinations (credentials via environment, see [docs/telegram.md](docs/telegram.md) and [docs/linkedin.md](docs/linkedin.md)); the other platforms still use the mock. An AI writing assistant API (correct, improve, review, explain, alternatives, adapt) runs on an offline mock provider, see [docs/ai-assistant.md](docs/ai-assistant.md). The dashboard with the writing workspace is in [docs/dashboard.md](docs/dashboard.md). Posts can also go through an optional approval round (`PENDING_APPROVAL` to `APPROVED`) with reviewer notes before scheduling. A weekly summary (`GET`/`POST /reports/weekly`) counts the last seven days and sends them to the same Telegram chat. Posts can carry images: uploads go to Cloudinary free tier through the API (`POST /posts/:id/media`), with a mock storage for tests. A real AI provider is not implemented yet.

## Goals

- Campaign and post management with draft versions.
- AI writing assistant that preserves meaning, dialect and user control.
- Reliable publishing: idempotency, retries, rate limits, per-destination state.
- Scheduling with a separate background worker.
- Mock platform first, then a real Telegram integration.
- A React dashboard with correct RTL and mixed Arabic-English support.

The core app, tests and local development must never require a paid AI API.

## Planned stack

| Area     | Choice                                                           |
| -------- | ---------------------------------------------------------------- |
| Backend  | TypeScript, NestJS, REST, Swagger/OpenAPI                        |
| Auth     | JWT with refresh-token rotation                                  |
| Database | PostgreSQL, Prisma (versioned migrations)                        |
| Queue    | BullMQ on Redis, separate worker app                             |
| Frontend | React, Vite, Tailwind CSS, TanStack Query                        |
| Testing  | Jest, Supertest                                                  |
| DevOps   | Docker Compose (Postgres, Redis), GitHub Actions, npm workspaces |

## Getting started

Prerequisites: Node.js 22 or newer (see `.nvmrc`), npm 10+, and Docker with Docker Compose.

```bash
# 1. Install dependencies for all workspaces
npm install

# 2. Create your local environment file (placeholders only, never commit .env)
cp .env.example .env

# 3. Start PostgreSQL and Redis in Docker
npm run infra:up
docker compose ps          # both services should become "healthy"

# 4. Apply the database migrations (and optionally create a demo user)
npm run db:migrate
SEED_USER_EMAIL=demo@example.com SEED_USER_PASSWORD=choose_a_password npm run db:seed

# 5. Run the API (http://localhost:3000) and the web app (http://localhost:5173)
npm run dev:api
npm run dev:web            # in a second terminal
```

Check the API: `curl http://localhost:3000/health` returns `{"status":"ok",...}`. Swagger UI is at <http://localhost:3000/docs>. The web app proxies `/api/*` to the API during development.

## Telegram publishing setup

The token and chat id live only in your local `.env`, which is git-ignored. Never commit them or paste them in an issue, PR or chat.

```bash
cp .env.example .env     # skip if you already have a .env
```

Open `.env` and add these two lines (the template has them commented out):

```text
TELEGRAM_BOT_TOKEN=<the token from BotFather>
TELEGRAM_CHAT_ID=@socialmediastudio
```

Set them for both the API and the worker (both read the same `.env`), restart both, then add `TELEGRAM` to a post's `targetPlatforms`. The bot must be an administrator of the channel with permission to post. A token that was shared in a chat should be treated as exposed: send `/revoke` to `@BotFather` and put the new token in `.env`. More in [docs/telegram.md](docs/telegram.md).

## LinkedIn publishing setup

LinkedIn publishes as one LinkedIn member through the free "Share on LinkedIn" product: create a developer app, add the product, generate a token with the `w_member_social` scope, and put it in `.env`:

```text
LINKEDIN_ACCESS_TOKEN=<the token>
```

Set it for both the API and the worker, restart both, then add `LINKEDIN` to a post's `targetPlatforms`. Tokens expire after about 60 days and renewal is a manual step. Full setup, author resolution and limitations: [docs/linkedin.md](docs/linkedin.md).

## AI writing assistant (Phase 8)

`POST /posts/:id/ai` returns a suggestion for a saved draft and never changes the post. The user accepts through `PATCH /posts/:id` with `source: "AI_ACCEPTED"`. It needs no key: `AI_PROVIDER=mock` is the only provider and the default. Details in [docs/ai-assistant.md](docs/ai-assistant.md).

## Dashboard (Phase 9)

Open the web app at <http://localhost:5173>, create an account and start a post. The writing workspace has the editor, the AI panel, version history, scheduling and publishing. New users get a guided tour on first visit, and the Guide page (`#/guide`) has a short tutorial for every feature. Screens, behaviour and limits: [docs/dashboard.md](docs/dashboard.md). Tutorials: [docs/user-guide.md](docs/user-guide.md).

## Mock platform (Phase 4)

A standalone fake social platform for developing and testing publishing without real social accounts. Build and run it with `npm run dev:mock`, then publish against `http://localhost:4100/v1/posts` with the `dev-mock-token` bearer token. It supports deterministic failure scenarios (rate limits with `Retry-After`, temporary and permanent failures, delays, ambiguous outcomes), idempotency-key deduplication, status lookup and HMAC-signed `post.published` webhooks. The full contract and scenario list: [docs/mock-platform.md](docs/mock-platform.md).

## Scheduling and worker (Phase 6)

A second process, the worker, publishes SCHEDULED posts when they are due, runs retries at the time the platform allows (`Retry-After` honored), and recovers deliveries left half-done by a crash. PostgreSQL is the source of truth; Redis and BullMQ only carry "look at this delivery" jobs, so losing Redis loses nothing the next sweep cannot rebuild. Start it with `npm run infra:up`, then `npm run dev:worker` (needs `REDIS_URL`, see `.env.example`). Details and guarantees: [docs/worker.md](docs/worker.md).

## Publishing engine (Phase 5)

`POST /posts/:id/publish` (with an `Idempotency-Key` header) publishes the post's current version to its target platforms: one **delivery** per destination, each with its own state machine, persisted attempts and platform idempotency key. Transient errors and rate limits wait in `RETRY_WAITING` (honoring `Retry-After`, bounded backoff with jitter), permanent errors fail, and ambiguous outcomes go to `RECONCILIATION_REQUIRED`, where an idempotent retry with the same key resolves them instead of risking a duplicate post. API idempotency keys are stored per user with a request hash: replays return the original response, changed payloads get a 409, and concurrent duplicates are safe. Details: [docs/publishing.md](docs/publishing.md).

| Endpoint                         | Purpose                                             |
| -------------------------------- | --------------------------------------------------- |
| `POST /posts/:id/publish`        | Publish the current version to all target platforms |
| `GET /posts/:id/deliveries`      | List a post's deliveries                            |
| `GET /deliveries/:id`            | One delivery with its attempt history               |
| `POST /deliveries/:id/retry`     | Run the next attempt now                            |
| `POST /deliveries/:id/reconcile` | Resolve an ambiguous outcome idempotently           |

## Auth API (Phase 2)

All endpoints live under `/auth` and are documented in Swagger. Passwords are hashed with argon2; refresh tokens are stored only as SHA-256 hashes and rotate on every use. Reusing an already-rotated or revoked refresh token revokes the whole token family (reuse detection).

| Endpoint              | Auth          | Purpose                                           |
| --------------------- | ------------- | ------------------------------------------------- |
| `POST /auth/register` | none          | Create an account, returns the token pair         |
| `POST /auth/login`    | none          | Log in, returns the token pair                    |
| `POST /auth/refresh`  | refresh token | Rotate the pair; reuse revokes the family         |
| `POST /auth/logout`   | none          | Revoke one refresh token (idempotent)             |
| `GET /auth/me`        | access token  | Own profile, looked up by the id inside the token |

The ownership rule for later modules: scope every query to the user id from the verified access token, never to an id from the request body or query.

The database-backed auth tests run when `DATABASE_URL` is set (CI provides a PostgreSQL service and applies the migrations to a clean database first). Without `DATABASE_URL` they are skipped and the rest of the suite still runs.

Stop the infrastructure with `npm run infra:down`. Avoid `docker compose down -v`: it deletes the database volume and its data.

## Scripts

| Command                | What it does                                          |
| ---------------------- | ----------------------------------------------------- |
| `npm run lint`         | ESLint over the whole repo                            |
| `npm run format:check` | Prettier check (`npm run format` to fix)              |
| `npm run typecheck`    | TypeScript type check in every workspace              |
| `npm run build`        | Build the API and web app                             |
| `npm test`             | Jest (API unit and HTTP tests), Vitest (web)          |
| `npm run dev:mock`     | Build and run the mock platform (port 4100)           |
| `npm run dev:worker`   | Run the worker in watch mode (needs Redis)            |
| `npm run db:migrate`   | Create/apply Prisma migrations locally (needs DB)     |
| `npm run db:deploy`    | Apply committed migrations (CI and production)        |
| `npm run db:seed`      | Create the demo user from `SEED_USER_*` variables     |
| `npm run check`        | Lint, format check, typecheck, build and test in turn |

CI (`.github/workflows/ci.yml`) runs lint, format check, typecheck, build and tests against PostgreSQL and Redis services, and validates the Compose file.

## Repository layout

```text
apps/api            NestJS API (ESM)
apps/web            React + Vite + Tailwind CSS + TanStack Query
apps/mock-platform  Deterministic fake social platform for publishing tests
prisma/             Prisma schema, committed migrations and seed script
docs/               Master plan, architecture, data model, backlog, ADRs
```

The worker is an entrypoint of `apps/api` (`src/worker`), so it shares Prisma and the publishing engine without a separate package. `packages/` is added if a later phase needs it.

## Known limitations

- NestJS 12 is ESM-only, so the API is an ES module project (`"type": "module"`, `.js` suffixes on relative imports) and its Jest tests run with `--experimental-vm-modules`.
- The mock platform stores everything in memory and delivers webhooks only once; it is a test tool, not a production adapter.
- The dashboard has no component or browser end-to-end tests yet. The worker has no health endpoint and no metrics; run one worker per environment until you have monitoring.

## Documentation

- [Master plan and roadmap](docs/master-plan.md)
- [Architecture](docs/architecture.md)
- [Data model proposal](docs/data-model.md)
- [Implementation backlog](docs/backlog.md)
- [Dashboard and writing workspace](docs/dashboard.md)
- [User guide (tutorials)](docs/user-guide.md)
- [Telegram adapter](docs/telegram.md)
- [LinkedIn adapter](docs/linkedin.md)
- [AI writing assistant](docs/ai-assistant.md)
- [Architecture decision records](docs/decisions/)

## Roadmap

| Phase | Name                                    | Status      |
| ----- | --------------------------------------- | ----------- |
| 0     | Architecture and project design         | Done        |
| 1     | Foundation (monorepo, API, web, Docker) | Done        |
| 2     | Database and authentication             | Done        |
| 3     | Campaigns and posts                     | Done        |
| 4     | Mock platform                           | Done        |
| 5     | Publishing engine and idempotency       | Done        |
| 6     | Scheduling and worker                   | Done        |
| 7     | Telegram integration                    | Done        |
| 8     | AI writing assistant                    | Done        |
| 9     | Dashboard and writing workspace         | Done        |
| 10    | LinkedIn integration                    | In review   |
| 11    | Hardening, CI, documentation            | Not started |

## License

MIT, see [LICENSE](LICENSE).
