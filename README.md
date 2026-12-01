# Social Media Studio

An AI-powered social media management platform: create campaigns, write and review posts with an AI writing assistant (Modern Standard Arabic, Egyptian Arabic, English, and mixed text), schedule them, and publish them reliably across platforms.

> **Status: Phase 5 (publishing engine) in review.** The API has campaigns and posts with draft history on Prisma/PostgreSQL, JWT auth with refresh-token rotation, and a publishing engine with idempotency, per-destination deliveries, retries and reconciliation against the deterministic `apps/mock-platform`. Scheduling, the worker and AI are not implemented yet.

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

## Mock platform (Phase 4)

A standalone fake social platform for developing and testing publishing without real social accounts. Build and run it with `npm run dev:mock`, then publish against `http://localhost:4100/v1/posts` with the `dev-mock-token` bearer token. It supports deterministic failure scenarios (rate limits with `Retry-After`, temporary and permanent failures, delays, ambiguous outcomes), idempotency-key deduplication, status lookup and HMAC-signed `post.published` webhooks. The full contract and scenario list: [docs/mock-platform.md](docs/mock-platform.md).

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
| `npm run db:migrate`   | Create/apply Prisma migrations locally (needs DB)     |
| `npm run db:deploy`    | Apply committed migrations (CI and production)        |
| `npm run db:seed`      | Create the demo user from `SEED_USER_*` variables     |
| `npm run check`        | Lint, format check, typecheck, build and test in turn |

CI (`.github/workflows/ci.yml`) runs lint, format check, typecheck, build and tests, and validates the Compose file.

## Repository layout

```text
apps/api            NestJS API (ESM)
apps/web            React + Vite + Tailwind CSS + TanStack Query
apps/mock-platform  Deterministic fake social platform for publishing tests
prisma/             Prisma schema, committed migrations and seed script
docs/               Master plan, architecture, data model, backlog, ADRs
```

`apps/worker` and `packages/` are added in the phases that need them.

## Known limitations

- NestJS 12 is ESM-only, so the API is an ES module project (`"type": "module"`, `.js` suffixes on relative imports) and its Jest tests run with `--experimental-vm-modules`.
- The mock platform stores everything in memory and delivers webhooks only once; it is a test tool, not a production adapter.
- There is no worker, publishing engine or product UI yet.

## Documentation

- [Master plan and roadmap](docs/master-plan.md)
- [Architecture](docs/architecture.md)
- [Data model proposal](docs/data-model.md)
- [Implementation backlog](docs/backlog.md)
- [Architecture decision records](docs/decisions/)

## Roadmap

| Phase | Name                                    | Status      |
| ----- | --------------------------------------- | ----------- |
| 0     | Architecture and project design         | Done        |
| 1     | Foundation (monorepo, API, web, Docker) | Done        |
| 2     | Database and authentication             | Done        |
| 3     | Campaigns and posts                     | Done        |
| 4     | Mock platform                           | In review   |
| 5     | Publishing engine and idempotency       | Not started |
| 6     | Scheduling and worker                   | Not started |
| 7     | Telegram integration                    | Not started |
| 8     | AI writing assistant                    | Not started |
| 9     | Dashboard and writing workspace         | Not started |
| 10    | Hardening, CI, documentation            | Not started |

## License

MIT, see [LICENSE](LICENSE).
