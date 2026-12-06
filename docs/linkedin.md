# LinkedIn Adapter (Phase 10)

LinkedIn is the second real publishing destination. It uses the free
"Share on LinkedIn" product (`POST /v2/ugcPosts`) and plugs into the engine
through the same `SocialPublisher` interface as the Telegram and mock
adapters. The engine, worker and state machine are unchanged.

## Why this shape

The Share API is free, needs no app review, and a member can post to their
own profile minutes after creating a developer app. A token belongs to one
LinkedIn member, so either each user connects their own account through the
OAuth flow below, or the deployment publishes as the single member named by
`LINKEDIN_ACCESS_TOKEN`.

## Setup

1. On <https://www.linkedin.com/developers/apps>, create an app. The
   **LinkedIn Page** field is a name search that returns five results, not a
   list of the pages you admin, so a new Page with a common name can lose to
   older companies with the same name. An individual developer can pick
   LinkedIn's own **Default Company Page for Individual Developer** instead;
   it needs no rename and no followers.
2. On the app's **Products** tab, add **Share on LinkedIn**. This grants the
   `w_member_social` scope. Optionally add **Sign In with LinkedIn using
   OpenID Connect**, which lets the app show the member's name and resolve the
   author through `/v2/userinfo`.
3. On the app's **Auth** tab, add the redirect URL the API will use:
   `https://<api host>/platform-accounts/linkedin/callback`. LinkedIn compares
   it exactly, so it has to match `LINKEDIN_REDIRECT_URI` character for
   character. Copy the **Client ID** and **Client secret** from the same tab.
4. Set the variables for **both** the API and the worker process. The three
   `LINKEDIN_CLIENT_*` / `LINKEDIN_REDIRECT_URI` values turn on per-user
   connections; the rest are optional:

```text
LINKEDIN_CLIENT_ID=<client id from the Auth tab>
LINKEDIN_CLIENT_SECRET=<client secret, never in the repository or a chat>
LINKEDIN_REDIRECT_URI=https://<api host>/platform-accounts/linkedin/callback
# Where the browser lands after the callback; defaults to the first CORS_ORIGIN:
WEB_APP_URL=https://hima-social-studio.pages.dev
# Optional, defaults to w_member_social:
LINKEDIN_OAUTH_SCOPES=w_member_social
# Optional single-token fallback for a demo deployment:
LINKEDIN_ACCESS_TOKEN=<token>
# Optional when the OpenID product is added:
LINKEDIN_AUTHOR_URN=urn:li:person:<member id>
# Optional, defaults to PUBLIC:
LINKEDIN_VISIBILITY=CONNECTIONS
```

Never commit the client secret or a token. `.env` is git-ignored; in
production they live in the host's environment (Render → Environment). The
adapter never logs a token and removes it from every error message it stores.

Then add `LINKEDIN` to a post's `targetPlatforms`.

Without a connected account or a deployment token, a LinkedIn delivery fails
with the permanent error `NOT_CONFIGURED`. It is never silently sent to the
mock.

## Connecting each user's own account

Each user connects their own LinkedIn member account on the dashboard's
Connections page. The app never sees a password: LinkedIn hosts the sign-in.

1. The dashboard calls `GET /platform-accounts/linkedin/authorize`. The API
   answers with the consent URL and a signed `state` (user id, expiry of ten
   minutes, random nonce) signed with `JWT_ACCESS_SECRET`. Nothing is stored
   server-side, so an abandoned flow leaves no row behind.
2. LinkedIn redirects the browser to
   `GET /platform-accounts/linkedin/callback?code=…&state=…`. That route is
   public on purpose: it arrives without a bearer token, and the signature on
   the state is what proves which user started the flow.
3. The API verifies the state, exchanges the code at
   `https://www.linkedin.com/oauth/v2/accessToken`, reads the member from
   `/v2/userinfo` (or `/v2/me`), and stores the tokens sealed with AES-256-GCM
   in `PlatformAccount` for that user: `label` is the member's name,
   `targetId` the member URN, `status` `ACTIVE`.
4. The browser is redirected to `WEB_APP_URL/#/connections?linkedin=connected`,
   or `?linkedin=error&reason=…` with a readable reason. The page shows the
   outcome, clears it from the address bar, and reloads the list.

`DeliveryExecutor` prefers the user's own token over `LINKEDIN_ACCESS_TOKEN`,
the same way it prefers a user's Telegram bot over the shared one. A user
without a connection still publishes through the shared token, under the
daily cap and with the shared footer.

## Token lifetime and renewal

Member tokens expire after about 60 days. A connected account carries its
expiry and, when LinkedIn issued one, a refresh token; the refresh token
program is not available to every app, so many connections have none.

- Within five minutes of expiry, a delivery renews the token first and stores
  the new one. A refresh that fails while the old token still works leaves the
  connection alone.
- A token that is expired with no way to renew marks the row `EXPIRED`. The
  Connections page then shows **Reconnect** and the delivery falls back to the
  shared account, or fails with `NOT_CONFIGURED` when there is none.
- A deployment that still uses a single `LINKEDIN_ACCESS_TOKEN` renews it by
  hand: generate a new one in the developer portal's OAuth 2.0 tools, update
  the environment, restart the API and worker, and retry the failed deliveries
  from the dashboard.

## Behavior

| LinkedIn answer                                  | Outcome           | Delivery state            |
| ------------------------------------------------ | ----------------- | ------------------------- |
| 201 with an `X-RestLi-Id` header                 | `PUBLISHED`       | `PUBLISHED`               |
| 201 without the id header                        | `AMBIGUOUS`       | `RECONCILIATION_REQUIRED` |
| 429 (uses the `Retry-After` header when present) | `RATE_LIMITED`    | `RETRY_WAITING`           |
| 401, 403 (expired/revoked token, missing scope)  | `PERMANENT_ERROR` | `FAILED`                  |
| 400, 404, 422 and other 4xx                      | `PERMANENT_ERROR` | `FAILED`                  |
| 5xx, timeout, unclear network error              | `AMBIGUOUS`       | `RECONCILIATION_REQUIRED` |
| Connection refused or DNS failure                | `TRANSIENT_ERROR` | `RETRY_WAITING`           |

- Posts are text-only (`shareMediaCategory: NONE`), so the content is never
  interpreted as markup.
- The character limit is 3000. The post rules check it when a post becomes
  READY, and the adapter checks it again before calling LinkedIn.
- `Delivery.remoteId` stores the share URN from `X-RestLi-Id`, which is
  enough to find the post later.

## Platform limitations

- **No idempotency.** LinkedIn has no idempotency key, and a share cannot be
  looked up by a client key. After an ambiguous outcome the engine stops in
  `RECONCILIATION_REQUIRED`. Check the LinkedIn profile first: if the post is
  there, do not reconcile; if it is missing,
  `POST /deliveries/:id/reconcile` sends it, and this is the one case where
  the endpoint can create a duplicate for LinkedIn.
- Text only. Images, article cards, mentions and article posts are not
  implemented (the API supports them; add them when needed).
- One member per delivery: the connected account's token, or
  `LINKEDIN_ACCESS_TOKEN` when the user connected nothing.
- Member tokens expire after about 60 days; a connection renews itself when
  LinkedIn issued a refresh token, and asks the user to reconnect otherwise.
- Member posts only. Posting to an organization Page needs the
  `w_organization_social` scope and a different author URN; not implemented.

## Tests

The automated tests run the adapter over real HTTP against a local stub of
`/v2/ugcPosts`, `/v2/userinfo` and `/v2/me`
(`apps/api/src/publishing/linkedin.publisher.spec.ts`). The connect flow has
its own tests for the signed state and the OAuth calls
(`apps/api/src/credentials/linkedin-oauth.spec.ts`). They need no token and
never contact LinkedIn. To try it for real, connect an account on the
Connections page, or set `LINKEDIN_ACCESS_TOKEN`, and publish a short post to
`LINKEDIN`.
