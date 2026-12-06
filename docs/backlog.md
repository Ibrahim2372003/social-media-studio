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

## Phase 5, Publishing engine and idempotency (implemented, in review)

- `SocialPublisher` interface and `PublisherRegistry`; first implementation `MockPlatformPublisher` talking HTTP to the mock platform, classifying outcomes as published / rate-limited / transient / permanent / ambiguous.
- `Delivery`, `PublishAttempt` and `IdempotencyRecord` models; third migration, including a partial unique index blocking duplicate active deliveries per version and platform.
- `POST /posts/:id/publish` with a required `Idempotency-Key` header: one delivery per target platform, pinned to the current version; replays return the stored response, changed payloads get 409, concurrent duplicates race on the unique constraint and wait for the winner's response.
- Delivery state machine (`PENDING/IN_PROGRESS/PUBLISHED/RETRY_WAITING/FAILED/RECONCILIATION_REQUIRED/CANCELLED`) with persisted attempts, `Retry-After` honored, bounded exponential backoff with jitter, and a retry budget (`PUBLISH_MAX_ATTEMPTS`).
- Ambiguous outcomes are never blindly republished: `POST /deliveries/:id/reconcile` resends the same platform idempotency key. Manual retry endpoint for `RETRY_WAITING`/`FAILED`. Republishing a version only retries the destinations that did not succeed.
- Details in [publishing.md](publishing.md).
- Tests: rule unit tests, adapter tests over real HTTP against a contract stub, and database-backed e2e with scripted publishers (idempotent replay, concurrency, ownership, failure classes, reconciliation, partial republish).

## Phase 6, Scheduling and worker (implemented, in review)

- Worker process (`npm run dev:worker`, `npm run start:worker --workspace @studio/api`): BullMQ on Redis, jobs carry only a delivery id. PostgreSQL stays the source of truth.
- Scheduling workflow: a sweep turns SCHEDULED posts that are due into PENDING deliveries for the post's current version.
- Atomic claim (`PENDING` / `RETRY_WAITING` to `IN_PROGRESS` with a lease) shared by the worker and the API, so duplicate jobs, two workers and manual retries cannot publish twice.
- Delayed jobs for retries, `Retry-After` honored through `nextRetryAt`; a job that fires early is re-queued, never run early.
- Restart and crash recovery: expired leases become an `AMBIGUOUS` attempt and `RETRY_WAITING`; the retry reuses the platform idempotency key. Redis loss is rebuilt from PostgreSQL by the next sweep.
- Fourth migration (`Delivery.leaseExpiresAt` and indexes). CI gains a Redis service.
- Tests: database-backed worker e2e (scheduling, duplicate jobs, retries, recovery) plus a Redis-backed BullMQ suite. Details in [worker.md](worker.md).

## Phase 7, Telegram adapter (implemented, in review)

- `TelegramPublisher` for the Bot API `sendMessage`, registered for the new `TELEGRAM` platform. Other platforms stay on the mock adapter.
- Fifth migration adds `TELEGRAM` to the `Platform` enum. Character limit 4096.
- Credentials come from `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` only. Missing credentials give a permanent `NOT_CONFIGURED` failure, never a silent mock. The token is redacted from stored errors.
- Honest classification: 429 with `retry_after` is rate limited, 4xx is permanent, 5xx and timeouts are ambiguous (Telegram has no idempotency key), refused connections are transient.
- The Bot API message id is stored as `remoteId` (`<chat id>:<message id>`).
- Tests use a local HTTP stub and need no credentials. Details and limitations in [telegram.md](telegram.md).

## Phase 8, AI writing assistant (implemented, in review)

- `apps/api/src/ai`: `AIWritingProvider` interface, `MockAIProvider` (deterministic, offline) and a strict schema validator for every provider response.
- `POST /posts/:id/ai` with operations `CORRECT`, `IMPROVE`, `REVIEW`, `EXPLAIN`, `ALTERNATIVES` and `ADAPT`. Works on the saved draft, returns a suggestion tied to `baseVersionId`, stores nothing.
- Approval workflow kept: a suggestion becomes content only through `PATCH /posts/:id` with `source: AI_ACCEPTED` and `baseVersionId`; stale bases get 409.
- Versioned prompt templates (`writing-v1`), timeout (`AI_TIMEOUT_MS`), input limit (`AI_MAX_INPUT_CHARS`), error mapping (502, 504) and no provider detail in client errors.
- Arabic, English and mixed-text test cases. No migration.
- Real provider still undecided; evaluation criteria are in [ai-assistant.md](ai-assistant.md).

## Phase 9, Dashboard and writing workspace (implemented, in review)

- `apps/web`: sign in and register, posts list with filters, campaigns, writing workspace, analytics. No new dependencies.
- Workspace: plain-text editor with Auto, LTR and RTL direction, per-platform character counts, conflict handling on save (409).
- AI panel with original and suggested text side by side (word diff), Accept, Reject and Try again; Review and Explain shown read-only; alternatives acceptable one by one.
- Version history with restore. Scheduling, publish now (one idempotency key per version) and delivery status with retry and reconcile.
- Loading, error and empty states everywhere. Basic analytics computed in the browser.
- Details and limits in [dashboard.md](dashboard.md).

## Phase 10, LinkedIn adapter (implemented, in review)

- `LinkedInPublisher` for the free Share API (`POST /v2/ugcPosts`), registered for the `LINKEDIN` platform. X, Facebook and Instagram stay on the mock adapter. No migration.
- Credentials come only from a user's own connected LinkedIn account, plus optional `LINKEDIN_VISIBILITY`. Without a connection, deliveries fail with the permanent `LINKEDIN_NOT_CONNECTED` error, never a silent mock and never another member's token. Tokens are redacted from stored errors.
- Images and videos ride along through the Images and Videos APIs: register the upload, send the bytes, attach the asset URN to the share. One asset per post, because `ugcPosts` carries one media item.
- Per-user connect flow (implemented, in review): `GET /platform-accounts/linkedin/authorize` returns the consent URL with a signed ten-minute state, and the public `GET /platform-accounts/linkedin/callback` verifies that state, exchanges the code, and stores the member token sealed in `PlatformAccount`. `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` and `LINKEDIN_REDIRECT_URI` turn it on; `WEB_APP_URL` says where the browser lands. The Connections page has a **Connect LinkedIn** card instead of the "comes next" note.
- The author is the connected member URN, the configured URN, or the token's own member resolved through `/v2/userinfo` (OpenID) with a `/v2/me` fallback. Character limit 3000.
- Honest classification: 201 with `X-RestLi-Id` is published (share URN stored as `remoteId`), 429 with `Retry-After` is rate limited, 401/403 is permanent (renew the token, never retry), other 4xx are permanent, 5xx and timeouts are ambiguous (LinkedIn has no idempotency key), refused connections are transient.
- Member tokens expire after about 60 days. A connection renews itself within five minutes of expiry when LinkedIn issued a refresh token, marks the row `EXPIRED` and asks for a reconnect when it did not, and a deployment token is renewed by hand.
- Tests use a local HTTP stub and need no credentials. Details and limitations in [linkedin.md](linkedin.md).

## Phase 11, Onboarding, guide and polish (implemented, in review)

- First-visit onboarding tour in `apps/web`: a guided card that walks through Posts, Campaigns, the writing workspace, the AI panel and publishing, Analytics and the Guide page. Skippable, remembered in `localStorage`, navigates as it goes, restartable from the Guide page. Built with React and Tailwind only - no new dependencies.
- Guide page (`#/guide`): a short numbered tutorial per feature, mirrored in [user-guide.md](user-guide.md) for reference outside the app.
- Pagination controls on the posts and campaigns lists (20 per page, Previous/Next, filters reset to page 1). The API paginated from the start; the client now uses it.
- Tests: `guide.test.ts` covers the tour persistence helpers and the integrity of the tour steps and guide sections. No migration, no API change.

## Phase 12, Content calendar (implemented, in review)

- `#/calendar` page in `apps/web`: six-week monthly grid of scheduled posts, previous/next month and Today, chips with time and platforms, click-through to the workspace.
- Drag a post to another day to reschedule it, keeping the time of day (`moveToDay` in `lib.ts`, tested).
- API: `SCHEDULED -> SCHEDULED` is now a legal transition, accepted only with a valid future `scheduledAt` and only while the post has no deliveries (`changeStatus`), so a post that is already publishing cannot be silently moved. Unit and e2e tests cover both the allowed move and the refusal.
- No migration, no new dependencies.

## Phase 13, Post templates (implemented, in review)

- `#/templates` page and `src/templates.ts`: seven ready-made formats (launch in English and Arabic, technical tip, weekly recap, behind the scenes, thank you, hiring/collaboration) with target platforms and bracketed placeholders.
- "Use template" creates a draft through the existing `POST /posts` and opens the workspace. No API change, no migration, no new dependencies.
- Tests: template integrity, per-platform length limits, Arabic coverage and preview shortening.

## Phase 14, Hashtags and best-time suggestions (implemented, in review)

- New AI operation `HASHTAGS` (prompt version `writing-v2`): schema `{hashtags: string[], notes: string[]}`, validated in `ai-response.ts` (each tag matches `#word`, no duplicates, at most ten).
- Mock provider `suggestHashtags`: keeps the post's own tags, then adds keyword tags (Latin and Arabic, stopwords removed, ten at most), with notes explaining what it did.
- Web: a Hashtags button in the AI panel showing the tags as chips and one "Add them to the post" action that goes through the normal AI-accept flow (new version, restorable).
- Best time: `bestPublishTime` (most common scheduled hour with at least three samples, otherwise 10:00) and `nextSlot` in `lib.ts`, shown in the publishing form with a "Use" button.
- Tests: hashtag suggestions (English, Arabic, duplicates, cap), schema validation, best-time history/default/tie behaviour and `nextSlot` boundaries.

## Phase 15, Approval flow (implemented, in review)

- New statuses `PENDING_APPROVAL` and `APPROVED` with transitions in `post-rules.ts` (READY -> PENDING_APPROVAL -> APPROVED -> SCHEDULED, plus send-back to DRAFT and withdraw to READY) and matching client rules in `NEXT_STATUSES`.
- `ChangeStatusDto.note` (max 500) and three new columns on `Post`: `approvalNote`, `approvalRequestedAt`, `approvedAt`. Migration `20261203190000_approval_flow`.
- Web: status-aware buttons in the publishing card (Request approval, Approve, Request changes, Withdraw), a reviewer note box, and the round's timestamps and latest note on screen. Pending posts are locked for editing.
- Tests: transition table including the shortcuts that must stay closed, publishability checks for PENDING_APPROVAL and APPROVED, and the client `NEXT_STATUSES` contract.

## Phase 16, Weekly summary to Telegram (implemented, in review)

- `apps/api/src/reports/reports.module.ts`: pure `buildWeeklySummary` + `ReportsService` + `GET/POST /reports/weekly`. Counts the last seven days of posts and deliveries per user, sends through the existing `TelegramPublisher`, and reports the honest outcome (not configured, rate limited, ambiguous) instead of assuming success.
- Web: a "Send me this week's summary" button in Analytics with the exact text shown, so the user sees what left the building.
- Tests: builder cases (quiet week, per-platform counts, singular/plural, streak, size cap) and a database-backed e2e suite for preview, counting, missing Telegram and per-user isolation.
- Not done yet: sending it automatically every week. The worker is the right place; the manual button came first because it needs no new scheduling surface.

## Phase 17, Images on a post (implemented, in review)

- `PostMedia` model plus migration `20261203200000_post_media`; post views include the media list.
- `MediaModule`: upload and delete endpoints, type and size validation (5 MB, PNG/JPEG/WebP/GIF), base64 payload so no multipart dependency is needed.
- Storage interface with `CloudinaryStorage` (signed upload, free tier) and `MockMediaStorage` (tests). Missing credentials outside tests throw a clear error naming the variables.
- Web: Media card in the workspace with picker, thumbnails and remove.
- Tests: signature and storage-selection unit tests, plus a database-backed e2e suite (attach, reject type, reject empty, another user's post, delete).
- Decided with the user: Cloudinary free tier, keys in his own `.env`, never in chat.
- Not done: images are not yet sent to the platforms. Telegram and LinkedIn publishers post text only; attaching the image needs a per-platform upload step, which is the next honest step if he wants pictures to actually publish.

## Phase 18, Free public deployment and configuration docs (implemented, in review)

- `render.yaml`: free Render web service for the API. The build installs dev dependencies, builds the API, applies the Prisma migrations and seeds the demo account; `/health` is the health check; secrets are prompted in the dashboard and never committed.
- Hosting platforms inject the port as `PORT`; `validateEnv` now uses it when `API_PORT` is unset, with tests for both orders.
- `CORS_ORIGIN` (comma-separated, trailing slashes tolerated) plus `enableCors` in `main.ts`, so a Cloudflare Pages dashboard can call the API. Unset stays same-origin only, which is what local development gets through the Vite proxy.
- Web: `VITE_API_BASE_URL` (read at build time) so a deployed bundle calls the API origin instead of the dev proxy; `apps/web/.env.example` documents it.
- `npm run db:seed` can also create demo content (`SEED_DEMO_DATA=1`): one campaign and four posts in draft, ready, pending-approval and scheduled states, so a public demo is not empty.
- Docs: `.env.example` rewritten with every variable, what it is and exactly where to get it; new `docs/deployment.md` (Neon, Render, Cloudflare Pages click by click, free-plan limits, demo limitations, troubleshooting, alternatives); new `docs/ai-workflow.md` (operations, request path, prompt versions, mock provider, plugging in a real provider with free options); README rewritten with configuration, deployment and API surface.
- Fixed stale text in `docs/ai-assistant.md` that still said `writing-v1`.
- Not done: the worker in the demo (Render's free plan has no background workers, so scheduled publishing stays off), images attached on publish, automatic weekly summary sending.

## Phase 19, Direct browser uploads (implemented, in review)

- Images no longer travel through the API. `POST /posts/:id/media/signature` mints a Cloudinary signature scoped to the caller's folder and a timestamp, the browser posts the file to `https://api.cloudinary.com/v1_1/<cloud>/image/upload`, and `POST /posts/:id/media/register` records what landed.
- `register` refuses anything that is not ours: wrong cloud, wrong resource kind, a public id outside this user's folder, or a URL the CDN does not answer for. It also takes the size from the CDN's `content-length` when there is one, so the stored number is the store's, not the browser's claim.
- The image cap is 10 MB, which is exactly Cloudinary's free-plan per-file limit. The old base64 route stays for tests and simple clients, and its JSON body limit went from 8 MB to 14 MB to match.
- Web: `MediaPanel` keeps the canvas downscale (long edge 2048, PNG when the picture has transparency, JPEG at 0.85 otherwise) and uploads with `XMLHttpRequest`, so a progress bar is a small change later. No new dependency.
- Why not an unsigned preset: the preset name would ship in public JavaScript, so anyone could upload into his Cloudinary account and spend the free plan's 25 monthly credits. See `docs/decisions/0004-direct-browser-uploads.md`.
- Tests: signature and claim unit tests (folder scoping, foreign URL, foreign public id, mock storage) and e2e cases for signing, registering, a foreign URL, an oversize claim and another user's post.
- Not done: video uploads (same route with `resourceType: video`, 100 MB, MP4, 3 seconds to 15 minutes), and images and video on the publish path (Telegram and LinkedIn still post text only).

## Phase 20, Video on a post (implemented, in review)

- Same direct upload as images, with `resourceType: video`: the signature carries the video endpoint, the browser posts the file to `.../video/upload`, and `register` records it.
- `PostMedia` gains `kind` (IMAGE or VIDEO) and `durationSeconds` (migration `20261204020000_media_video`). The workspace renders a `<video controls>` thumbnail for a video and shows the length next to the size.
- Limits: 100 MB and MP4 only, between 3 seconds and 15 minutes, which is Cloudinary's free per-file cap and the duration both LinkedIn and Instagram accept. Images stay at 10 MB.
- `MediaPanel` skips the canvas downscale for video, reads the length from the file before uploading, refuses an out-of-range clip before it is sent, and shows upload progress from `XMLHttpRequest`.
- The assistant now says "No changes needed" instead of staying silent when a suggestion would change nothing.
- Tests: video signing and caps in the storage spec, and e2e cases for a video with a duration and for a clip longer than 15 minutes.
- Not done: publishing a video to LinkedIn (initializeUpload, part upload, finalize) and Instagram (container status poll until FINISHED). Those are the next phase.

## Phase 21, Per-user platform accounts (Telegram first)

- `PlatformAccount` model and migration `20261205160000_platform_accounts`: one row per user and platform, secret sealed with AES-256-GCM, plus `Delivery.usedSharedCredentials` for the cap.
- `CredentialsService` resolves a delivery's own account and decrypts it; `TelegramPublisher` posts with it when present and falls back to `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` when not. The rest of the engine is untouched.
- `GET /platform-accounts`, `POST /platform-accounts/telegram` (verified against Telegram before storing), `DELETE /platform-accounts/:platform`. Secrets are never returned.
- A **Connections** page in the app: per-platform cards, the three-step bot setup, connect and disconnect.
- Shared-account guard: `SHARED_PUBLISH_DAILY_CAP` (5), `SHARED_PUBLISH_EXEMPT_EMAILS` for the owner's login, and `SHARED_PUBLISH_FOOTER` so shared posts say where they came from.
- Docs: [credentials.md](credentials.md). Tests: secret box, publisher target, cap boundary.
- Not done: Facebook and Instagram connections; they need OAuth and real adapters first.

## Open decisions to resolve before their phase

- Publishing images: the media card stores and shows images, but publishers still send text only. Telegram can send a photo by URL; LinkedIn needs an image upload call first. Worth deciding before promising pictures in posts.
- Multi-user approval: the approval flow is single-user today (the same person requests and approves). Real reviewers need user accounts and a role, which is the next thing to decide if he wants it.
- Rich-text editor: Phase 9 shipped a plain-text editor on purpose (all platforms take plain text); revisit if formatting is needed.
- Real AI provider: access, pricing, privacy, Arabic quality (still open after Phase 8; criteria in ai-assistant.md).

- Deploying the worker on a free tier: scheduled publishing needs a long-lived process plus Redis. Options are a host with a free background worker, or a scheduled job that runs the worker's sweep. Decide only if the demo should publish on a schedule.
- Per-user credentials for Facebook and Instagram: Telegram and LinkedIn have their own flows; the other two need OAuth and real adapters first. Decide the order when their adapters exist.
- Demo data reset: the public demo's Neon branch is throwaway. Decide whether it needs a scheduled reset (a free Neon branch reset, or a cron in the deploy pipeline) or whether "anyone can register, data may vanish" is enough.
