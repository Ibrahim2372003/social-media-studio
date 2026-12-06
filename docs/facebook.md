# Facebook Page Adapter (Phase 11)

Publishes a post to a Facebook Page, as the Page, with the Page access token
of the person who connected it. Same shape as the LinkedIn adapter: the user
signs in with Facebook, the Studio stores the token encrypted, and a delivery
for `FACEBOOK` goes out as the Page they picked.

## Why this shape

A Facebook Page post is made with a **Page** access token, not the member's.
Meta hands out Page tokens from `/me/accounts` while a member token is in hand,
so the connect flow reads them once, seals them with the rest of the account,
and the delivery uses the one Page the user chose. Nothing needs a background
job: the tokens arrive during the OAuth callback.

## Setup

1. Create a Meta app at <https://developers.facebook.com/apps/creation/>.
2. Use case: **Manage everything on your Page**. Add the optional permission
   **pages_manage_posts**, and **pages_read_engagement** if it is not on.
   `pages_show_list` comes with the use case.
3. App settings -> Basic: privacy policy URL (this project serves `/privacy`).
4. Facebook Login -> Settings -> **Valid OAuth Redirect URIs**:
   `https://<your-api-host>/platform-accounts/facebook/callback`
5. Set the three values on the API deployment:

```bash
META_APP_ID=...
META_APP_SECRET=...
# Optional: derived from RENDER_EXTERNAL_URL when unset, so a Render deploy
# needs only the two values above.
# FACEBOOK_REDIRECT_URI=https://<your-api-host>/platform-accounts/facebook/callback
# Optional, when the app is a "Facebook Login for Business" app: the
# configuration id replaces the scope list in the dialog.
# FACEBOOK_LOGIN_CONFIG_ID=
# Optional overrides:
# FACEBOOK_OAUTH_SCOPES=pages_show_list,pages_manage_posts,pages_read_engagement
# FACEBOOK_GRAPH_VERSION=v27.0
```

`FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET` are accepted as aliases for the two
required values. With only the id and the secret set on a Render deploy,
`FACEBOOK_REDIRECT_URI` is derived from `RENDER_EXTERNAL_URL` as
`https://<host>/platform-accounts/facebook/callback`; that is the URL to
register in the Meta app. Without the id and secret the Facebook card on
Connections says connecting is not set up yet, and Facebook deliveries fail
with `NOT_CONFIGURED` instead of silently using the mock.

**No App Review and no business verification** are needed while the app stays
in Development mode and the only people using it have a role on the app. Meta
may keep app-generated posts visible only to role users in Development mode;
switch the app to Live (still no review while only role users use it) when the
posts must be public.

## Connecting each user's own account

1. Connections -> Facebook -> Connect. The API answers with the consent URL
   and a signed `state` (same mechanism as LinkedIn, `linkedin-state.ts`).
2. Facebook returns to `/platform-accounts/facebook/callback`. The API swaps
   the short-lived token for a long-lived one, reads the member, reads
   `/me/accounts`, and seals everything into one `PlatformAccount` row.
3. One Page: it is selected straight away. More than one: the card asks which
   Page to publish as, and `POST /platform-accounts/facebook/page` stores the
   choice.

`GET /platform-accounts/facebook/pages` returns Page ids and names only. The
Page tokens never leave the server.

## Token lifetime and renewal

Page tokens obtained this way do not expire on their own, and the long-lived
member token lasts about 60 days. The adapter does not refresh in the
background: a Page token Meta rejects (code 190) marks the delivery
`PERMANENT_ERROR` and the card shows **Reconnect**, which is the honest
signal. Reconnecting replaces the sealed payload and the Page choice is kept
when the same Page is still administered.

## Behavior

- `POST /{version}/{page-id}/feed` with `message` and the Page token.
- 200 with a post id -> `PUBLISHED`, remote id is `<page-id>_<post-id>`.
- 429, or Graph codes 4, 17, 32, 613 -> `RATE_LIMITED`, honouring
  `Retry-After`.
- 401/403, or codes 10, 190, 200, 294 -> `PERMANENT_ERROR`: reconnecting is a
  manual step, never a retry.
- Other 4xx -> `PERMANENT_ERROR` (the Page rejected the post).
- 5xx, timeouts, unclear network failures -> `AMBIGUOUS`, because the post may
  exist. The delivery stops in `RECONCILIATION_REQUIRED` for a person to check
  the Page.
- Connection refused or DNS failure -> `TRANSIENT_ERROR` (nothing was sent).

Facebook has no client-supplied idempotency key, so a retry cannot be
deduplicated by the platform; the classification above is what keeps the
engine from guessing.

## Platform limitations

- Text only. Images and videos would need the `/{page-id}/photos` and
  `/{page-id}/videos` endpoints plus the media already stored in the Studio.
- The post is attributed to the Page. Posting as the member's own profile is a
  different integration (`/me/feed`) and is deliberately not wired.
- A Page token can only act on the Pages the connecting member administers.
  Nothing here can post to a Page the user does not control.

## Tests

`apps/api/src/publishing/facebook.publisher.spec.ts` runs the adapter over
real HTTP against a local stub of the Graph feed endpoint: publish, missing
target, empty post, over-length post, expired token (and that the token is
redacted from the message), `Retry-After`, a 5xx as ambiguous, and the
registry wiring. No test touches the real Facebook or needs credentials.
