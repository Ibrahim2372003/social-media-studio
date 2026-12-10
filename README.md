# Social Media Studio

An AI-powered social media management platform: create campaigns, write and review posts with an AI writing assistant (Modern Standard Arabic, Egyptian Arabic, English and mixed text), schedule them, and publish them reliably across platforms.

> **Status: deployed.** Live at <https://social-media-studio-oclt.onrender.com>; phases 0 to 18 are merged on `main`. The API has campaigns and posts with draft history on Prisma/PostgreSQL, JWT auth with refresh-token rotation, and a publishing engine with idempotency, per-destination deliveries, retries and reconciliation. A separate worker (BullMQ on Redis) publishes scheduled posts and recovers after crashes. Telegram, LinkedIn and Facebook are real publishing destinations; X and Instagram use a deterministic mock. Posts carry images (Cloudinary free tier), go through an optional approval round, and can be planned on a calendar with templates, hashtag and best-time suggestions. The dashboard is a React app with full RTL and mixed Arabic-English support.

## Try it

Live demo: <https://social-media-studio-oclt.onrender.com>

No account and no credentials: the sign-in screen offers **Try the demo** for a sample
workspace with campaigns and posts already in it, and **Continue as guest** for a read-only
look around.

The dashboard is a static build of `apps/web`, and the live demo serves it from Render. The
Cloudflare Pages copy is published by `.github/workflows/deploy-dashboard.yml` on every merge
to `main`; that job skips itself while the Cloudflare secrets are unset, so its build can
trail `main`. The demo and guest entry points are on `main`.

## What it does

- **Write once, fit everywhere.** One draft, per-platform character limits, and an `ADAPT` operation that reshapes the text for X, LinkedIn or Instagram.
- **AI assistant that suggests, never decides.** Seven operations (correct, improve, review, explain, alternatives, adapt, hashtags). A suggestion is returned and the post changes only when the user accepts it. See [docs/ai-workflow.md](docs/ai-workflow.md).
- **Reliable publishing.** One delivery per destination with its own state machine, idempotency keys, `Retry-After` handling, bounded backoff, and `RECONCILIATION_REQUIRED` for ambiguous outcomes instead of a silent duplicate post.
- **Scheduling with a separate worker.** PostgreSQL is the source of truth; Redis only carries "look at this delivery" jobs, so losing Redis loses nothing the next sweep cannot rebuild.
- **Approval before publishing.** `DRAFT -> READY -> PENDING_APPROVAL -> APPROVED -> SCHEDULED`, with a reviewer note and timestamps.
- **Arabic first.** RTL layout, Arabic punctuation, mixed-direction text, and an assistant that keeps the dialect you wrote in.

## Stack

| Area     | Choice                                                        |
| -------- | ------------------------------------------------------------- |
| Backend  | TypeScript, NestJS (ESM), REST, Swagger/OpenAPI               |
| Auth     | JWT with refresh-token rotation, argon2 password hashes       |
| Database | PostgreSQL, Prisma (versioned migrations)                     |
| Queue    | BullMQ on Redis, separate worker process                      |
| Frontend | React, Vite, Tailwind CSS, TanStack Query                     |
| Testing  | Jest, Supertest (API), Vitest (web)                           |
| DevOps   | Docker Compose locally, GitHub Actions, npm workspaces        |
| Hosting  | Render (API), Neon (PostgreSQL), Cloudflare Pages (dashboard) |

## Run it locally

Prerequisites: Node.js 22 or newer (see `.nvmrc`), npm 10+, and Docker with Docker Compose.

```bash
# 1. Dependencies for every workspace
npm install

# 2. Your environment file (the template explains every variable)
cp .env.example .env

# 3. PostgreSQL and Redis in Docker
npm run infra:up

# 4. Schema, plus a demo account and optional demo content
npm run db:migrate
SEED_USER_EMAIL=demo@example.com SEED_USER_PASSWORD=choose_a_password SEED_DEMO_DATA=1 npm run db:seed

# 5. API on :3000 and web on :5173 (two terminals)
npm run dev:api
npm run dev:web
```

- API health: <http://localhost:3000/health> returns `{"status":"ok",...}`
- API documentation: <http://localhost:3000/docs>
- Dashboard: <http://localhost:5173> (the dev server proxies `/api` to the API)
- Worker, when you want scheduled posts to actually publish: `npm run dev:worker` (needs `REDIS_URL`)

## Deploy it free

No card, no Vercel, nothing running on your machine: the API on Render's free web service, PostgreSQL on Neon's free plan, the dashboard on Cloudflare Pages' free plan. `render.yaml` in the repository root is the whole API configuration.

Click-by-click steps, free-plan limits, the demo's honest limitations and troubleshooting: [docs/deployment.md](docs/deployment.md).

What the free deployment gives up: Render's free plan has no background worker, so `render.yaml` sets `INLINE_SCHEDULER=1` and the API runs the scheduling sweep itself every minute, which is why scheduled posts still publish on the demo (see [docs/deployment.md](docs/deployment.md) for the trade-off). Telegram, LinkedIn and Cloudinary are unset in a fresh deployment, so a delivery or an upload without them reports `NOT_CONFIGURED` rather than failing silently. The public demo has Telegram and Cloudinary configured and LinkedIn not.

## Configuration

Every variable is documented in [`.env.example`](.env.example): what it is, whether it is required, and exactly where to get the value. The short version:

| Variable                                                               | Needed for               | Where the value comes from                                                             |
| ---------------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                         | Everything               | Docker Compose locally, or Neon (Project -> Connect)                                   |
| `JWT_ACCESS_SECRET`                                                    | Everything in production | You generate it: `openssl rand -hex 32`                                                |
| `SEED_USER_EMAIL`, `SEED_USER_PASSWORD`                                | A demo account           | You choose them                                                                        |
| `CORS_ORIGIN`                                                          | A deployed dashboard     | The dashboard's origin, e.g. `https://social-media-studio-oclt.onrender.com`                    |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`                               | Publishing to Telegram   | `@BotFather` for the token, the channel handle or id for the chat                      |
| `LINKEDIN_ACCESS_TOKEN`                                                | Publishing to LinkedIn   | LinkedIn developer portal, "Share on LinkedIn" product                                 |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Image upload             | Cloudinary console, free plan                                                          |
| `REDIS_URL`                                                            | The worker               | Docker Compose locally, or Upstash (free)                                              |
| `VITE_API_BASE_URL`                                                    | A deployed dashboard     | The API's public URL; set at build time in `apps/web/.env.local` or the Pages settings |

Secrets belong in `.env` (git-ignored) or the hosting dashboard. Never in an issue, a PR, a chat or a screenshot. If one leaks, revoke it at the provider and issue a new one.

## AI writing assistant

`POST /posts/:id/ai` returns a suggestion for a saved draft and never changes the post; the user accepts through `PATCH /posts/:id` with `source: "AI_ACCEPTED"` and the version it was built from. The provider today is offline and rule-based (`AI_PROVIDER=mock`), so no key and no cost are involved. Operations, prompt versions, response validation, and how to plug in a real provider (including free tiers) are in [docs/ai-workflow.md](docs/ai-workflow.md); the design notes are in [docs/ai-assistant.md](docs/ai-assistant.md).

## Publishing destinations

- **Telegram**: bot token from `@BotFather`, bot added to the channel as an administrator. Setup and limits: [docs/telegram.md](docs/telegram.md).
- **LinkedIn**: free "Share on LinkedIn" product on a developer app, token with `w_member_social`, expires after about 60 days. Setup and author resolution: [docs/linkedin.md](docs/linkedin.md).
- **Mock platform**: `npm run dev:mock` starts a deterministic fake platform (port 4100) that can produce rate limits, temporary and permanent failures, delays and ambiguous outcomes on demand. Contract and scenarios: [docs/mock-platform.md](docs/mock-platform.md).

## API surface

| Area       | Endpoints                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Health     | `GET /health`                                                                                                                    |
| Auth       | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `GET /auth/me`                                            |
| Campaigns  | `GET/POST /campaigns`, `GET/PATCH/DELETE /campaigns/:id`                                                                         |
| Posts      | `GET/POST /posts`, `GET/PATCH/DELETE /posts/:id`, `GET /posts/:id/versions`                                                      |
| AI         | `POST /posts/:id/ai`                                                                                                             |
| Media      | `POST /posts/:id/media/signature`, `POST /posts/:id/media/register`, `POST /posts/:id/media`, `DELETE /posts/:id/media/:mediaId` |
| Publishing | `POST /posts/:id/publish` (with `Idempotency-Key`), `GET /posts/:id/deliveries`                                                  |
| Deliveries | `GET /deliveries/:id`, `POST /deliveries/:id/retry`, `POST /deliveries/:id/reconcile`                                            |
| Reports    | `GET /reports/weekly`, `POST /reports/weekly`                                                                                    |

Full request and response shapes: Swagger at `/docs` on a running API. The ownership rule everywhere: scope every query to the user id from the verified access token, never to an id from the request body or query.

## Scripts

| Command                | What it does                                           |
| ---------------------- | ------------------------------------------------------ |
| `npm run lint`         | ESLint over the whole repo                             |
| `npm run format:check` | Prettier check (`npm run format` to fix)               |
| `npm run typecheck`    | TypeScript check in every workspace                    |
| `npm run build`        | Build the API and the web app                          |
| `npm test`             | Jest (API) and Vitest (web)                            |
| `npm run check`        | Lint, format, typecheck, build and test in turn        |
| `npm run dev:api`      | API in watch mode                                      |
| `npm run dev:web`      | Dashboard dev server                                   |
| `npm run dev:worker`   | Worker in watch mode (needs Redis)                     |
| `npm run dev:mock`     | Build and run the mock platform on port 4100           |
| `npm run db:migrate`   | Create/apply migrations locally                        |
| `npm run db:deploy`    | Apply committed migrations (CI and production)         |
| `npm run db:seed`      | Demo account, and demo content with `SEED_DEMO_DATA=1` |
| `npm run infra:up`     | PostgreSQL and Redis in Docker (`infra:down` to stop)  |

CI (`.github/workflows/ci.yml`) runs lint, format check, typecheck, build and the full test suite against PostgreSQL and Redis services, and validates the Compose file.

The database-backed API tests run when `DATABASE_URL` is set; without it they are skipped and the rest of the suite still runs. The worker's queue tests need `REDIS_URL` and are skipped without it.

## Project layout

```text
apps/api            NestJS API (ESM) and the worker entrypoint (src/worker)
apps/web            React + Vite + Tailwind CSS + TanStack Query dashboard
apps/mock-platform  Deterministic fake social platform for publishing tests
prisma/             Schema, committed migrations, seed script
docs/               Deployment, AI workflow, architecture, data model, ADRs, backlog
render.yaml         Free Render blueprint for the API
```

The worker is an entrypoint of `apps/api`, so it shares Prisma and the publishing engine without a separate package.

## Known limitations

- NestJS 12 is ESM-only, so the API is an ES module project (`"type": "module"`, `.js` suffixes on relative imports) and its Jest tests run with `--experimental-vm-modules`.
- The mock platform stores everything in memory; it is a test tool, not a production adapter.
- X and Instagram have no adapter yet, so they go to the mock platform (`npm run dev:mock`). That mock is not running on the live demo, so publishing to X or Instagram there ends in a connection error. Telegram, LinkedIn and Facebook are real adapters and answer `NOT_CONFIGURED` instead.
- Images are stored and shown on a post, but the publishers still send text only: attaching the picture on Telegram or LinkedIn is not implemented.
- The worker has no health endpoint or metrics; run one worker per environment.
- The dashboard has unit tests but no browser end-to-end tests yet.
- The free demo has no worker, so scheduled publishing is off there (see [docs/deployment.md](docs/deployment.md)).

## Documentation

- [Deployment (free plan, click by click)](docs/deployment.md)
- [AI workflow](docs/ai-workflow.md)
- [Architecture](docs/architecture.md)
- [Data model](docs/data-model.md)
- [Dashboard and writing workspace](docs/dashboard.md)
- [User guide (tutorials)](docs/user-guide.md)
- [Publishing engine](docs/publishing.md)
- [Worker](docs/worker.md)
- [Telegram adapter](docs/telegram.md)
- [LinkedIn adapter](docs/linkedin.md)
- [AI assistant design notes](docs/ai-assistant.md)
- [Mock platform](docs/mock-platform.md)
- [Implementation backlog](docs/backlog.md)
- [Master plan and roadmap](docs/master-plan.md)
- [Architecture decision records](docs/decisions/)

## Roadmap

| Phase | Name                                          | Status    |
| ----- | --------------------------------------------- | --------- |
| 0-9   | Foundation to dashboard and writing workspace | Merged    |
| 10    | LinkedIn integration                          | Merged    |
| 11    | Onboarding, guide and polish                  | Merged    |
| 12    | Content calendar                              | Merged    |
| 13    | Post templates                                | Merged    |
| 14    | Hashtags and best-time suggestions            | Merged    |
| 15    | Approval flow                                 | Merged    |
| 16    | Weekly summary to Telegram                    | Merged    |
| 17    | Images on a post                              | Merged    |
| 18    | Free public deployment and configuration docs | Merged    |

## License

MIT, see [LICENSE](LICENSE).
