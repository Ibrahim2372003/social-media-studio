# Per-user platform accounts

Each user can connect their own account for a platform, so their posts go out
as them. A user who has not connected one publishes through the studio's
shared account instead, which is capped per day and marked in the post.

Telegram and LinkedIn have this. X, Facebook and Instagram keep their current
behaviour (the mock adapter) until they get their own connection flow.

## Data model

`PlatformAccount` (migration `20261205160000_platform_accounts`) holds one row
per user and platform:

| Column                                           | Meaning                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `platform`                                       | `TELEGRAM`, `LINKEDIN`, …                                         |
| `encryptedSecret`, `iv`, `authTag`, `keyVersion` | The secret, sealed with AES-256-GCM                               |
| `label`                                          | What the account is, for display: `@studio_bot`                   |
| `targetId`                                       | Where posts go: a chat id, or a LinkedIn member URN. Not a secret |
| `targetLabel`                                    | Human name of the destination: the channel title                  |
| `status`                                         | `ACTIVE`; anything else is ignored when resolving a delivery      |

`Delivery.usedSharedCredentials` records whether a delivery went out through
the shared account. The daily cap counts those rows.

## Encryption

`apps/api/src/credentials/secret-box.ts` seals each secret with AES-256-GCM
and a fresh 12-byte IV, and stores ciphertext, IV and authentication tag
separately. The key is derived once with scrypt from:

1. `CREDENTIAL_ENCRYPTION_KEY` when set, otherwise
2. `JWT_ACCESS_SECRET`.

Set the dedicated key in the deployment before anyone connects an account.
Changing either secret afterwards makes existing rows undecryptable; those
deliveries fall back to the shared account and the user reconnects. The API
never returns a secret: list and connect responses carry only `label`,
`targetId`, `targetLabel` and `status`.

## Endpoints

All but the LinkedIn callback need a bearer token and act only on the caller's
own rows.

- `GET /platform-accounts` lists what the caller connected, without secrets.
- `POST /platform-accounts/telegram` with `{ "botToken": "…", "chatId": "@my_channel" }`
  checks the token with Telegram before storing it: `getMe` proves the token,
  `getChat` proves the chat is visible to the bot, and `getChatMember` proves
  the bot is an administrator there. Any failure returns 400 with a message
  that says what to fix, and nothing is stored.
- `GET /platform-accounts/linkedin/authorize` answers `{ "url": "…" }`: the
  LinkedIn consent page carrying a signed `state` (user id, ten-minute expiry,
  nonce) signed with `JWT_ACCESS_SECRET`. It returns 400 naming the missing
  variables when the deployment has no LinkedIn app configured.
- `GET /platform-accounts/linkedin/callback?code=…&state=…` is public on
  purpose: LinkedIn sends the browser here without a bearer token, and the
  state signature is what proves who started the flow. It verifies the state,
  exchanges the code, stores the tokens sealed, and redirects to
  `WEB_APP_URL/#/connections?linkedin=connected` or `…?linkedin=error&reason=…`.
  It never answers with JSON a person would end up staring at.
- `DELETE /platform-accounts/:platform` removes the row. Unknown platforms are
  a 400, a missing row is a 404.

## Publishing

`DeliveryExecutor.runClaimed` resolves the delivery owner's account for the
platform and passes it in `PublishRequest.target`, which is a union:
`{ platform: 'TELEGRAM', botToken, chatId }` or
`{ platform: 'LINKEDIN', accessToken, authorUrn? }`. `TelegramPublisher` posts
with that bot and chat when the target is present, and with
`TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` when it is not. `LinkedInPublisher`
posts with the member token and URN when the target is present, and fails with
the permanent error `LINKEDIN_NOT_CONNECTED` when it is not: there is no shared
LinkedIn identity to fall back to. Everything else in the engine (claims,
retries, reconciliation, the inline scheduler) is unchanged, so a scheduled
post and a manual one behave the same.

## Shared-account guard

Only Telegram and Facebook post through the shared project account. LinkedIn
is deliberately not on that list: its token belongs to one person, so a
"shared" LinkedIn post would publish under that person's name. A LinkedIn
delivery without the owner's own connection fails closed instead.

Three settings keep the shared account from being a free megaphone:

- `SHARED_PUBLISH_DAILY_CAP` (default `5`): how many posts one account may
  send through a shared account in 24 hours. A post over the cap fails with
  `SHARED_QUOTA_REACHED` and a message telling the user to connect their own
  account. `0` turns the cap off.
- `SHARED_PUBLISH_EXEMPT_EMAILS`: comma-separated logins the cap never applies
  to. The owner's own account belongs here.
- `SHARED_PUBLISH_FOOTER` (default `posted via the Social Media Studio demo`):
  a line appended to posts that go through the shared account, so readers can
  tell them apart. Empty keeps shared posts clean.

## Connecting Telegram, as a user

1. Message `@BotFather`, send `/newbot`, and copy the token.
2. Add the bot to the channel as an administrator with permission to post.
3. Open **Connections** in the app, paste the token and the channel handle
   (`@my_channel` or a numeric chat id), and press Connect.

## Connecting LinkedIn, as a user

1. On **Connections**, press **Connect LinkedIn**.
2. LinkedIn asks for the sign-in and for permission to post on the member's
   behalf (`w_member_social`).
3. The browser comes back to the dashboard connected, and the card shows the
   member's name. **Disconnect** removes the stored tokens.

A connection that expires shows **Reconnect** instead of **Connected**; the
row stays until the user disconnects, so the reason is visible
(docs/linkedin.md).

## Tests

`secret-box.spec.ts` covers sealing, the fresh IV, a wrong key and a tampered
ciphertext. `telegram.publisher.spec.ts` covers a delivery that carries its
own target, including one where no shared bot is configured.
`linkedin-oauth.spec.ts` covers the signed state (wrong secret, edited body,
expiry) and the OAuth calls against a local stub.
`delivery-rules.spec.ts` covers the cap boundary.

## Next

- Facebook and Instagram: same shape, after their real adapters exist.
