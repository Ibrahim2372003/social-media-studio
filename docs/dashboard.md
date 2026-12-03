# Dashboard and writing workspace (Phase 9)

The web app in `apps/web` is a single-page React app. It talks to the API through `/api` (proxied to port 3000 in development). No new dependencies were added.

## Screens

| Route              | What it does                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------- |
| sign in / register | Shown when there is no session. Errors from the API are shown on the form.                    |
| `#/posts`          | List with search, status and campaign filters. "New post" opens the workspace.                |
| `#/posts/:id`      | Writing workspace: editor, platforms, AI panel, version history, schedule and publish.        |
| `#/campaigns`      | Create, archive, restore and delete campaigns. "Posts" filters the post list.                 |
| `#/analytics`      | Counts by status and platform, average length, next scheduled posts.                          |
| `#/guide`          | A short tutorial for every feature, with a button to restart the first-visit tour (Phase 11). |

Routing uses the URL hash, so no server rewrite rules are needed.

## Writing workspace

- **Editor.** A plain-text editor (a `<textarea>`), not a rich-text editor. Every target platform in this project takes plain text, so bold or lists would be lost on publish. The decision to skip a rich-text library is deliberate and can be revisited if a platform with formatting is added.
- **Saving.** "Save version" sends `PATCH /posts/:id` with the `baseVersionId` the editor was opened on. If the post changed elsewhere the API answers 409; the editor keeps the user's text and offers to load the latest version.
- **Direction.** Auto, LTR and RTL. Auto uses `dir="auto"`, so each line follows its first letter, which suits Arabic with English words. All previews (suggestions, versions, alternatives) use the same direction as the editor.
- **Limits.** Character counts are shown per selected platform and turn red when over. The API stays the authority and rejects over-limit READY posts.
- **AI panel.** Seven operations. The assistant works on the saved version, so the buttons are disabled while there are unsaved changes. A text suggestion shows the original and the suggestion with a word-level diff. **Accept** saves it with `source: AI_ACCEPTED`. **Reject** drops it. **Try again** runs the same operation again. Review and Explain results are read-only. Alternatives can be accepted one by one.
- **Version history.** Newest first, with the source (you, AI suggestion, restored). "Restore this version" creates a new version; nothing is deleted.
- **Scheduling and publishing.** Status buttons follow the API's allowed transitions. "Publish now" sends one `Idempotency-Key` per version, so pressing it again after a network error replays the same request instead of publishing twice. Delivery states poll every 5 seconds while a delivery is pending or waiting to retry. Failed or waiting deliveries have "Retry now"; ambiguous ones have "Check outcome".
- **States.** Every screen has a loading, error (with retry where it makes sense) and empty state.

## Sessions

Access and refresh tokens are stored in `localStorage`. This is simple but any script running on the page can read it, so the app must not load third-party scripts. A request that gets 401 refreshes the tokens once and retries; if the refresh fails the user is signed out. Moving the refresh token to an httpOnly cookie is a Phase 10 hardening candidate.

## Analytics

The analytics are computed in the browser from the latest 100 posts (the API page limit), and say so when there are more. There is no analytics endpoint and no per-platform engagement data: the mock platform and Telegram adapter do not return any.

## Hashtags and best time (Phase 14)

- **Hashtags** is a new AI operation (`HASHTAGS`, prompt version `writing-v2`). The mock provider is rule-based: it keeps the hashtags already in the post, then adds keyword-derived tags (Latin and Arabic, stopwords removed, at most ten). The response is validated like every other operation (each tag matches `#word`, no duplicates, at most ten), and "Add them to the post" goes through the normal accept flow, so it is a new version the user can undo.
- **Best time** is computed in the browser from the user's own posts (`bestPublishTime`): the most common scheduled hour once there are at least three, otherwise a neutral 10:00. The publishing form shows it with a "Use" button that fills the next occurrence of that hour (`nextSlot`). There is no engagement data to learn from, and the UI says where the number comes from.

## Images on a post (Phase 17)

- The browser uploads the file straight to the media store. `POST /posts/:id/media/signature` returns `{cloudName, apiKey, timestamp, folder, signature, uploadUrl, maxBytes, allowedTypes}`; the browser posts the file to `uploadUrl` with the folder and signature, then calls `POST /posts/:id/media/register` with `{publicId, url, contentType, filename, bytes}`. The API checks the URL is ours (our cloud, our resource kind, this user's folder), asks the CDN for the real size, enforces the 10 MB image cap and writes the `PostMedia` row. The bytes never touch the API, so a 10 MB photo does not need a 14 MB JSON body.
- `POST /posts/:id/media` still takes `{filename, contentType, data}` base64 and is kept for tests and clients that cannot upload directly. `DELETE /posts/:id/media/:mediaId` removes the row. Every post view carries its `media` list.
- Storage is behind a three-method interface (`apps/api/src/media/media.storage.ts`): `CloudinaryStorage` signs (`sign`), confirms (`claim`) and can still upload server-side, using the API secret (SHA-1 of the sorted parameters plus the secret, no SDK, no unsigned preset); `MockMediaStorage` keeps tests and CI free of credentials. `mediaStorageFromEnv` picks one: credentials present -> Cloudinary; `NODE_ENV=test` -> mock; otherwise it throws with the exact variables to set, so a missing configuration is a clear error rather than a silent fake.
- Why not an unsigned preset: it would put an upload permission for his Cloudinary account in public JavaScript, and anyone could spend the free plan's credits. A signature minted per user and per post, scoped to that user's folder and valid for about an hour, is the narrow version of the same convenience.
- Setup: put `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` from the Cloudinary free dashboard in the API's `.env`. Optional `CLOUDINARY_FOLDER` (default `social-media-studio`) and `CLOUDINARY_API_BASE_URL` (used by the screenshot run against a local fake).
- The workspace has a Media card: file picker, thumbnails, size and a Remove action. Deleting removes the attachment row only; the asset stays in Cloudinary, which is the safe direction (no accidental data loss).

## Weekly summary (Phase 16)

- `GET /reports/weekly` returns the summary text without sending anything; `POST /reports/weekly` sends it to the user's Telegram chat and reports whether it went out.
- The text is built by `buildWeeklySummary` in `apps/api/src/reports/reports.module.ts` from counts over the last seven days: posts written, published deliveries per platform, failed deliveries, posts scheduled ahead, posts waiting for approval and the number of days with a publication. The builder is pure, so its tests need no database.
- Sending reuses `TelegramPublisher`, so the same honest classification applies (a missing token is reported as "Telegram is not set up", an ambiguous network failure is never claimed as sent). The idempotency key is one per user per week.
- The Analytics page has the button and shows the exact text that was sent (or would be). It is a manual button today; a scheduled weekly send belongs in the worker, which already runs on BullMQ, and is the natural next step if he wants it automatic.

## Approval flow (Phase 15)

- Posts gained two statuses: `PENDING_APPROVAL` and `APPROVED`. The rules live in `apps/api/src/posts/post-rules.ts` and mirror on the client in `NEXT_STATUSES` (`apps/web/src/lib.ts`): READY can ask for approval, a pending post can be approved, sent back to DRAFT for changes, or withdrawn to READY, and only an APPROVED post (or READY, when no approval was asked for) can be scheduled. DRAFT cannot skip to approval and a pending post cannot skip to SCHEDULED.
- `POST /posts/:id/status` takes an optional `note` (max 500 characters). The post stores `approvalNote`, `approvalRequestedAt` and `approvedAt`; the note survives a send-back so the writer can see what to change. Migration: `20261203190000_approval_flow`.
- The publishing card shows the round: "Waiting for approval since ...", "Approved ...", and "Reviewer note: ...". A note box appears for READY (request) and PENDING_APPROVAL (approve or request changes).
- A pending post is not editable (`isEditable` covers DRAFT and READY only), so the writing workspace locks it until the round ends.
- Approval is optional and single-user for now: the same person can request and approve. A real multi-user reviewer role needs user accounts beyond the demo token, which is an open decision.

## Calendar (Phase 12)

- `#/calendar` shows a six-week monthly grid (Monday first) of posts that have a scheduled time, with the time of day and target platforms on each chip. A post is placed on its local day; the current month is counted in the header.
- Dragging a chip to another day reschedules the post with `POST /posts/:id/status` (`SCHEDULED` to `SCHEDULED`), keeping the time of day. The API allows that move only while the post has no deliveries: once the worker has handed it to a publisher the calendar refuses to move it, so the grid never promises something the scheduler will not honor.
- Clicking a chip opens the writing workspace. Drafts and READY posts without a scheduled time do not appear; scheduling happens in the workspace.

## Templates (Phase 13)

- `#/templates` lists the ready-made formats in `src/templates.ts` (project launch in English and Arabic, technical tip, weekly recap, behind the scenes, thank you, hiring/collaboration). Each card shows the platforms it targets and a preview of its first line.
- "Use template" creates a draft with the template text and platforms already set and opens the writing workspace. Templates are plain text with bracketed placeholders; nothing is locked.
- The list is static data, so there is no API or migration. A test checks every template fits the character limit of every platform it targets.

## Onboarding and pagination (Phase 11)

- **Tour.** On their first visit (after signing in) users get a guided tour: a small card that walks through Posts, Campaigns, the writing workspace, the AI panel and publishing, Analytics and the Guide page. It can be skipped or finished, is remembered in `localStorage` (`studio.tourSeen`), navigates the app as it goes, and can be restarted from the Guide page. It is built with React and Tailwind only - no tour library.
- **Guide page.** `#/guide` shows a short numbered tutorial per feature, from the same content module as the tour (`src/guide.ts`), mirrored in [user-guide.md](user-guide.md).
- **Pagination.** Posts and campaigns list 20 per page with Previous/Next controls; changing a filter returns to page 1. The API paginated from the start; the client just had not used it.

## Tests

`apps/web/src/lib.test.ts` covers direction detection, platform limits, the word diff (including Arabic), analytics and routing. `apps/web/src/api.test.ts` covers token storage, the refresh-and-retry flow, session end and the idempotency header. `apps/web/src/guide.test.ts` covers the tour persistence helpers and the integrity of the tour steps and guide sections. There are no component tests yet: they need a DOM test environment (jsdom and Testing Library), which is a new dependency and was left out to keep the lockfile unchanged.

## Not done

- No component or browser end-to-end tests.
- No dark mode or language switcher; the interface text is English (the tour and guide included).
- Worker status (Redis) is not shown in the UI.
- The tour is a card at the bottom of the screen, not a spotlight that highlights each control; a spotlight overlay can come later if wanted.
