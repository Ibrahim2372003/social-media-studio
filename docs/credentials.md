# Per-user platform accounts

Each user can connect their own account for a platform, so their posts go out
as them. A user who has not connected one publishes through the studio's
shared account instead, which is capped per day and marked in the post.

Telegram is the first platform with this. LinkedIn, X, Facebook and Instagram
keep their current behaviour (shared account or the mock adapter) until they
get their own connection flow.

## Data model

`PlatformAccount` (migration `20261205160000_platform_accounts`) holds one row
per user and platform:

| Column                                           | Meaning                                                      |
| ------------------------------------------------ | ------------------------------------------------------------ |
| `platform`                                       | `TELEGRAM`, `LINKEDIN`, …                                    |
| `encryptedSecret`, `iv`, `authTag`, `keyVersion` | The secret, sealed with AES-256-GCM                          |
| `label`                                          | What the account is, for display: `@studio_bot`              |
| `targetId`                                       | Where posts go: a chat id. Not a secret                      |
| `targetLabel`                                    | Human name of the destination: the channel title             |
| `status`                                         | `ACTIVE`; anything else is ignored when resolving a delivery |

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

All three need a bearer token and act only on the caller's own rows.

- `GET /platform-accounts` lists what the caller connected, without secrets.
- `POST /platform-accounts/telegram` with `{ "botToken": "…", "chatId": "@my_channel" }`
  checks the token with Telegram before storing it: `getMe` proves the token,
  `getChat` proves the chat is visible to the bot, and `getChatMember` proves
  the bot is an administrator there. Any failure returns 400 with a message
  that says what to fix, and nothing is stored.
- `DELETE /platform-accounts/:platform` removes the row. Unknown platforms are
  a 400, a missing row is a 404.

## Publishing

`DeliveryExecutor.runClaimed` resolves the delivery owner's Telegram account
and passes it in `PublishRequest.target`. `TelegramPublisher` posts with that
bot and chat when the target is present, and with `TELEGRAM_BOT_TOKEN` /
`TELEGRAM_CHAT_ID` when it is not. Everything else in the engine (claims,
retries, reconciliation, the inline scheduler) is unchanged, so a scheduled
post and a manual one behave the same.

## Shared-account guard

Two settings keep the shared account from being a free megaphone:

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

## Tests

`secret-box.spec.ts` covers sealing, the fresh IV, a wrong key and a tampered
ciphertext. `telegram.publisher.spec.ts` covers a delivery that carries its
own target, including one where no shared bot is configured.
`delivery-rules.spec.ts` covers the cap boundary.

## Next

- LinkedIn: OAuth 2.0 authorization per user, storing the refresh token instead
  of a pasted token.
- Facebook and Instagram: same shape, after their real adapters exist.
