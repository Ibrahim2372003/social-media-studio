# Telegram Adapter (Phase 7)

Telegram is the first real publishing destination. It uses the Bot API
`sendMessage` method and plugs into the engine through the same
`SocialPublisher` interface as the mock adapter. The engine, worker and
state machine are unchanged.

## Why Telegram

A bot token is free and takes minutes to get, there is no app review, and a
channel is a safe place to publish for real. X, LinkedIn, Facebook and
Instagram need developer approval, so they stay on the mock adapter.

## Setup

1. In Telegram, talk to `@BotFather`, send `/newbot` and copy the token.
2. Create a channel (or use a group) and add the bot. In a channel the bot
   must be an administrator with permission to post.
3. Find the chat id: a public channel can use its handle (`@my_channel`).
   For a private chat, send a message and read `chat.id` from
   `https://api.telegram.org/bot<token>/getUpdates`. Channel ids look like
   `-1001234567890`.
4. Set the variables for **both** the API and the worker process:

```text
TELEGRAM_BOT_TOKEN=<token from BotFather>
TELEGRAM_CHAT_ID=@my_channel
```

Never commit the token. `.env` is git-ignored; in production use the
host's secret store. If a token leaks, revoke it with `/revoke` in BotFather.
The adapter never logs the token and removes it from every error message it
stores.

Then add `TELEGRAM` to a post's `targetPlatforms`.

Without both variables, a Telegram delivery fails with the permanent error
`NOT_CONFIGURED`. It is never silently sent to the mock.

## Behavior

| Telegram answer                                                 | Outcome           | Delivery state            |
| --------------------------------------------------------------- | ----------------- | ------------------------- |
| `ok` with a message id                                          | `PUBLISHED`       | `PUBLISHED`               |
| 429 (uses `parameters.retry_after`)                             | `RATE_LIMITED`    | `RETRY_WAITING`           |
| 400, 401, 403, 404 (bad token, bot not in chat, chat not found) | `PERMANENT_ERROR` | `FAILED`                  |
| 5xx, timeout, unclear network error                             | `AMBIGUOUS`       | `RECONCILIATION_REQUIRED` |
| Connection refused or DNS failure                               | `TRANSIENT_ERROR` | `RETRY_WAITING`           |

- Text is sent as plain text with no `parse_mode`, so `*`, `_` and `<` in a
  post are never read as markup.
- The character limit is 4096. The post rules check it when a post becomes
  READY, and the adapter checks it again before calling Telegram.
- `Delivery.remoteId` stores `<chat id>:<message id>`, which is enough to
  find or delete the message later.

## Platform limitations

- **No idempotency.** Telegram has no idempotency key, and a bot cannot read
  a message back. After an ambiguous outcome the engine stops in
  `RECONCILIATION_REQUIRED`. Look in the chat first. If the message is
  there, do not reconcile again; if it is missing, `POST /deliveries/:id/reconcile`
  sends it, and this is the one case where the endpoint can create a
  duplicate for Telegram.
- Text only. Images, links previews control, edits and deletes are not
  implemented.
- One destination chat per deployment (`TELEGRAM_CHAT_ID`). Per-user
  accounts arrive with a `SocialAccount` model in a later phase.
- Telegram limits bots to about 20 messages per minute in one group and
  about one message per second in one chat. The engine honors `retry_after`.

## Tests

The automated tests run the adapter over real HTTP against a local stub of
`sendMessage` (`apps/api/src/publishing/telegram.publisher.spec.ts`). They
need no token and never contact Telegram. To try it for real, set the two
variables above and publish a short post to `TELEGRAM`.
