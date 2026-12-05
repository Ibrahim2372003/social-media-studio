# Free public deployment

The app runs publicly for $0 with no card: the API on Render's free web service,
PostgreSQL on Neon's free plan, the dashboard on Cloudflare Pages' free plan.
Nothing here needs Vercel, and nothing runs on your own machine.

```text
browser
  |  https://hima-social-studio.pages.dev   (static React build)
  |        |
  |        +-- fetch https://social-media-studio-api.onrender.com  (NestJS)
  |                     |
  |                     +-- PostgreSQL  (Neon, free)
  +-- images ----------> Cloudinary (free, optional)
```

## What the free plans give you

| Service          | Free allowance (checked December 2026)                                                                                  | What it means here                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Render           | 750 instance hours per month, one free web service, spins down after 15 minutes idle, ~1 minute to wake, ephemeral disk | The API sleeps when nobody uses it; the first request after a quiet spell waits a minute |
| Neon             | No card, 100 projects, 1 GB storage per project, 100 compute hours per project per month, scales to zero when idle      | More than enough for a demo; the database pauses when unused and wakes in under a second |
| Cloudflare Pages | 500 builds per month, 20,000 files, 25 MiB per file, unlimited requests and bandwidth                                   | The React dashboard, served from Cloudflare's network                                    |

Sources: <https://render.com/docs/free>, <https://neon.com/pricing>,
<https://developers.cloudflare.com/pages/platform/limits/>. Free plans change;
recheck before relying on a number.

Two consequences worth knowing up front:

- **Render's free plan has no background workers.** Scheduled publishing normally
  needs the worker (`docs/worker.md`), which wants Redis and a second process.
  The demo instead runs the same sweep inside the API (`INLINE_SCHEDULER=1`), so
  a scheduled post does publish: on the first tick after the service is awake.
  Use the worker when the exact time matters.
- **Keeping the service awake.** A Free web service spins down after 15 minutes
  without traffic, which would make a scheduled post wait for the next visitor.
  The `Keep the demo API awake` workflow (`.github/workflows/keep-warm.yml`) pings
  `/health` every 10 minutes, so the instance stays up and the scheduler ticks.
  That uses about 720-744 of the 750 Free instance hours a workspace gets each
  calendar month, which fits one always-on service and nothing more. GitHub's
  cron is best effort (a run can start minutes late) and GitHub disables
  scheduled workflows after 60 days without a commit, so the keep-alive is not
  a guarantee; the worker is the dependable answer.
- **Nothing is stored on the Render disk.** Data lives in Neon, images in
  Cloudinary. That is also why a redeploy loses nothing that matters.

## Before you start

- The repository on GitHub (`Ibrahim2372003/social-media-studio`).
- Three accounts, all free and none asking for a card: [Neon](https://neon.com),
  [Render](https://render.com), [Cloudflare](https://dash.cloudflare.com).
- Nothing else. No local copy of the project is needed.

## Step 1: the database on Neon

1. Sign up at <https://neon.com> (GitHub sign-in is fine) and open the console.
2. **Create project**. Name it `social-media-studio`, pick a region close to you
   (for Egypt: AWS `eu-central-1`, Frankfurt), keep the default Postgres version.
3. On the project dashboard open **Connect** (or **Connection string**) and copy
   the string. It looks like:
   `postgresql://neondb_owner:...@ep-cool-name-123456.eu-central-1.aws.neon.tech/neondb?sslmode=require`
4. Keep the `?sslmode=require` part. That whole line is `DATABASE_URL`.

You do not create tables by hand: the deploy applies the Prisma migrations.

## Step 2: the API on Render

The deployed API is a plain Render web service, `social-media-studio-api`, on the
free plan. `render.yaml` in the repository records the same configuration, but it
is a reference, not the thing that runs: the service is **not** Blueprint-managed,
so editing `render.yaml` does not change it. Change the service in the Render
dashboard, then update `render.yaml` to match so the two do not drift.

1. Sign up at <https://render.com> with GitHub and let it see the repository.
2. **New +** -> **Web Service**. Pick `Ibrahim2372003/social-media-studio`.
   - Language **Node**, plan **Free**, region **Frankfurt**.
   - Branch: `main`.
   - Build command:
     `npm ci --include=dev && npm run build --workspace @studio/api && npm run db:deploy && npm run db:seed`
   - Start command: `npm run start --workspace @studio/api`
   - Health check path: `/health`
3. Under **Environment**, set:
   - `DATABASE_URL`: the Neon string from step 1.
   - `SEED_USER_EMAIL`: the demo login you want, for example `demo@studio.app`.
   - `SEED_USER_PASSWORD`: 8 characters or more. You choose it; it is not stored
     anywhere else.
   - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`: the
     free Cloudinary account the media uploads go to. **Set these before the
     first deploy.** The API refuses to start without them and the deploy fails
     with `Media storage is not configured`.
   - `CORS_ORIGIN`: `https://hima-social-studio.pages.dev` unless you pick another
     Pages name in step 3; then keep the two in sync.
   - `JWT_ACCESS_SECRET`: any long random string, or let Render generate one.
   - Optional, all off by default so the demo publishes nothing: `AI_PROVIDER`,
     `LINKEDIN_*`, `TELEGRAM_*`.
4. **Create Web Service**. The first build installs dependencies, builds the API,
   applies the migrations, seeds the demo account and one campaign with four
   posts, then starts. Expect five to ten minutes.
5. When it turns green, copy the service URL, something like
   `https://social-media-studio-api.onrender.com`, and open `/health`. You should
   get `{"status":"ok",...}`. The API documentation is at `/docs`.

If the build fails, the log says which step: a wrong `DATABASE_URL` fails at
`prisma migrate deploy`, a missing Cloudinary variable fails when the app starts.

## Step 3: the dashboard on Cloudflare Pages

The project this deployment actually uses is a **Direct Upload** project created
with `wrangler pages deploy`, not a Git-connected one, so Cloudflare does not
build it when you push; see "Every deploy after the first one" below. Connecting
to Git, as below, is the simpler path if you are starting fresh and want Pages to
build on every push.

1. In the Cloudflare dashboard go to **Workers & Pages** -> **Create** ->
   **Pages** -> **Connect to Git**, and pick the repository.
2. Name the project `hima-social-studio` so the URL matches the `CORS_ORIGIN` in
   `render.yaml` (`https://hima-social-studio.pages.dev`). If you pick another
   name, update `CORS_ORIGIN` on Render to match.
   **Pick a name that is actually yours.** `<name>.pages.dev` is global across
   all Cloudflare accounts, so a common name like `social-media-studio` already
   belongs to someone else: opening it shows _their_ site, not yours. The name
   must be unique. If the URL you get does not show this app's login screen,
   the name was taken: rename the project and put the new URL in `CORS_ORIGIN`
   on Render, then redeploy.
3. Build settings:
   - Framework preset: **None**
   - Build command: `npm ci --include=dev && npm run build --workspace @studio/web`
   - Build output directory: `apps/web/dist`
   - Root directory: leave empty (the repository root)
4. **Environment variables (production)**:
   - `VITE_API_BASE_URL` = the Render URL from step 2, no trailing slash, no `/api`
   - `NODE_VERSION` = `22`
5. **Save and Deploy**. The first build takes a few minutes.

## Step 4: check it end to end

1. Open the Pages URL (`https://hima-social-studio.pages.dev` unless you renamed it). If it shows a passcode page or any page that is not this app's login screen, the name belongs to someone else: rename the project and update `CORS_ORIGIN`.
2. Log in with `SEED_USER_EMAIL` and `SEED_USER_PASSWORD`. The seeded campaign and
   its four posts should be there.
3. Open a post, use the AI panel, the calendar, templates and hashtags. Those are
   all local to the API and need no external service.
4. Try **Publish**. Without Telegram credentials the delivery fails with
   `NOT_CONFIGURED`, which is the honest answer: no credentials were given, so
   nothing was sent. With `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` set it
   publishes to that chat for real, and the post's delivery shows `PUBLISHED`
   with the message id.

If the page loads but every request fails in the browser console with a CORS
error, `CORS_ORIGIN` does not match the Pages origin exactly (scheme, host, no
trailing slash). Fix it in Render -> Environment and redeploy.

## Every deploy after the first one

Two separate things have to happen after a merge to `main`, and they are not
automatic in the same way.

**The API.** The service has Auto-Deploy set to **On Commit**, so a push to
`main` should build and deploy by itself. When a merge does not appear on the
service's Deploys page within a minute, Render never heard about the push: open
**Account settings** -> **Git Deployment Credentials** -> **Options** ->
**Configure on GitHub** and make sure the Render GitHub App has access to this
repository. Until that is fixed, deploy by hand: **Manual Deploy** ->
**Deploy latest commit**.

**The dashboard.** The Cloudflare Pages project `hima-social-studio` is a
**Direct Upload** project: nothing builds when you push. Rebuild and upload
after every merge:

```bash
VITE_API_BASE_URL=https://social-media-studio-api.onrender.com npm run build --workspace @studio/web
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  npx wrangler pages deploy apps/web/dist --project-name hima-social-studio --branch main
```

**Then check they match.** The service page shows the commit it is running, and
`git log --oneline -1` on `main` shows the one Pages was built from. If they
differ, one of the two steps above did not run.

## What the demo does and does not do

Works with no external accounts:

- Accounts, login, campaigns, posts, versions, the AI assistant (mock provider),
  calendar, templates, hashtags and best-time suggestions, approval flow, media
  library UI (upload needs Cloudinary), the weekly summary preview.

Needs something you have not configured:

- **Publishing to Telegram or LinkedIn**: set the variables from `.env.example`
  in Render -> Environment. Then it publishes for real. Telegram is the cheap
  one: a bot token from `@BotFather` and a channel, both free, no review
  (`docs/telegram.md`).
- **Image upload**: set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and
  `CLOUDINARY_API_SECRET` (from <https://cloudinary.com/console>, free plan).
  Without them the upload returns a clear "media storage is not configured".
  The browser uploads the file straight to Cloudinary with a signature the API
  mints, so the API holds the credentials but never the image bytes.
- **Scheduled publishing and automatic retries**: the demo covers this with
  `INLINE_SCHEDULER=1` (see above). The worker is the exact-timing answer and
  needs a Redis URL (Upstash has a free tier) and a host that runs long-lived
  processes. Not part of the free demo.
- **Sending the weekly summary automatically**: same worker reason.

## The demo database is throwaway

- Anyone who opens the site can register their own account, so treat the data as
  public. Do not put real client content in the demo.
- To reset it: Neon console -> **Branches** -> reset the main branch, or delete
  the project and create a new one (then update `DATABASE_URL` on Render).
- The seeded demo account is recreated by the next build only if it is missing.

## Rotating keys and turning it off

- Every secret lives in the Render dashboard (Environment tab) or the Cloudflare
  Pages settings, never in the repository.
- To rotate one: change it at the provider, paste the new value in the dashboard,
  redeploy. Rotating `JWT_ACCESS_SECRET` logs everyone out, which is the point.
- To stop paying attention to it: suspend the Render service, or delete it. Neon
  and Cloudflare Pages can be deleted the same way. Nothing else is left running.

## Why not Vercel, and what else would work

- The API is a long-lived NestJS process with Prisma; serverless functions are a
  poor fit and Vercel's free plan is not meant for it. That is why the API is on
  Render.
- Alternatives that also fit the free, no-card constraint: Fly.io (needs a card
  eventually), Koyeb (free web service), Railway (trial credit only), Cloudflare
  Workers (needs a rewrite to the Workers runtime). Render + Neon is the least
  moving parts for this codebase today.
- The dashboard is a plain Vite build, so any static host works: Netlify, GitHub
  Pages, Render static sites. Cloudflare Pages is used here for unlimited
  requests and a fast network.

## Troubleshooting

| Symptom                                    | Cause and fix                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| First request takes ~1 minute              | The free Render service was asleep. It wakes on the first request; later requests are fast. |
| `prisma migrate deploy` fails in the build | `DATABASE_URL` is wrong or missing `?sslmode=require`. Copy the Neon string again.          |
| Browser console shows a CORS error         | `CORS_ORIGIN` on Render must equal the Pages origin exactly. Redeploy after changing it.    |
| Login works, then every request 401        | The API restarted with a new `JWT_ACCESS_SECRET`. Log in again.                             |
| Publish says `NOT_CONFIGURED`              | Expected: Telegram/LinkedIn variables are unset. Add them in Render to publish for real.    |
| Pages build fails at `tsc`                 | `NODE_VERSION` was not set to 22 in the Pages environment.                                  |
| Demo data missing after a reset            | The seed runs at build time. Trigger **Manual Deploy** on Render to run it again.           |
