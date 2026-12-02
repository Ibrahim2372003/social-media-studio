# LinkedIn Adapter (Phase 10)

LinkedIn is the second real publishing destination. It uses the free
"Share on LinkedIn" product (`POST /v2/ugcPosts`) and plugs into the engine
through the same `SocialPublisher` interface as the Telegram and mock
adapters. The engine, worker and state machine are unchanged.

## Why this shape

The Share API is free, needs no app review, and a member can post to their
own profile minutes after creating a developer app. The token belongs to one
LinkedIn member, so the deployment publishes as that member, the same way the
Telegram adapter publishes into one configured chat.

## Setup

1. On <https://www.linkedin.com/developers/apps>, create an app and verify
   the LinkedIn Page it is associated with (LinkedIn asks for a Page; a
   personal test Page works).
2. On the app's **Products** tab, add **Share on LinkedIn**. This grants the
   `w_member_social` scope. Optionally add **Sign In with LinkedIn using
   OpenID Connect**, which lets the adapter resolve the author from the
   token through `/v2/userinfo` instead of configuring `LINKEDIN_AUTHOR_URN`.
3. Create a token. For a personal deployment the quickest route is the
   **OAuth 2.0 tools** token generator in the developer portal
   (<https://www.linkedin.com/developers/tools/oauth>): pick the app, check
   `w_member_social` (and `openid`/`profile` if the OpenID product was
   added), and generate. A full OAuth redirect flow for connecting arbitrary
   accounts is a later phase.
4. Set the variables for **both** the API and the worker process:

```text
LINKEDIN_ACCESS_TOKEN=<the token>
# Optional when the OpenID product is added:
LINKEDIN_AUTHOR_URN=urn:li:person:<member id>
# Optional, defaults to PUBLIC:
LINKEDIN_VISIBILITY=CONNECTIONS
```

Never commit the token. `.env` is git-ignored; in production use the host's
secret store. The adapter never logs the token and removes it from every
error message it stores.

Then add `LINKEDIN` to a post's `targetPlatforms`.

Without a token, a LinkedIn delivery fails with the permanent error
`NOT_CONFIGURED`. It is never silently sent to the mock.

## Token lifetime and renewal

Member tokens expire after about 60 days and LinkedIn offers no refresh for
this product. When a token dies, deliveries fail with the permanent
`LINKEDIN_401` error. Renewal is a manual step: generate a new token the same
way, update `.env`, restart the API and worker, and retry the failed
deliveries from the dashboard.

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
- One member per deployment (`LINKEDIN_ACCESS_TOKEN`). Per-user connected
  accounts with a full OAuth redirect flow arrive with a `SocialAccount`
  model in a later phase.
- Member tokens expire after about 60 days; renewal is manual (above).
- Member posts only. Posting to an organization Page needs the
  `w_organization_social` scope and a different author URN; not implemented.

## Tests

The automated tests run the adapter over real HTTP against a local stub of
`/v2/ugcPosts`, `/v2/userinfo` and `/v2/me`
(`apps/api/src/publishing/linkedin.publisher.spec.ts`). They need no token
and never contact LinkedIn. To try it for real, set `LINKEDIN_ACCESS_TOKEN`
and publish a short post to `LINKEDIN`.
