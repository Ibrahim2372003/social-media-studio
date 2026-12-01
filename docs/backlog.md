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

## Phases 3-10

Tracked at the roadmap level in the master plan. Detailed tasks will be added here when each phase starts.

## Open decisions to resolve before their phase

- Rich-text editor evaluation (before Phase 9).
- Real AI provider: access, pricing, privacy, Arabic quality (before Phase 8).
- Scheduling recovery strategy details (Phase 6).
