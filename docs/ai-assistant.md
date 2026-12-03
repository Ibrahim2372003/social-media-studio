# AI Writing Assistant (Phase 8)

The assistant is a backend module (`apps/api/src/ai`). It works on the saved
draft of a post and returns a **suggestion**. It never edits a post by itself.

## API

`POST /posts/:id/ai` (JWT required, owner only), body:

```json
{ "operation": "CORRECT", "platform": "X", "count": 3 }
```

| Operation      | What it returns                                                 | Extra input                  |
| -------------- | --------------------------------------------------------------- | ---------------------------- |
| `CORRECT`      | `{ text, notes[] }` spelling, spacing, punctuation fixed        |                              |
| `IMPROVE`      | `{ text, notes[] }` correction plus tighter wording             |                              |
| `REVIEW`       | `{ verdict, score, issues[] }` problems, nothing rewritten      | `platform` optional (limits) |
| `EXPLAIN`      | `{ summary, tone, language, counts, hashtags, mentions, urls }` |                              |
| `ALTERNATIVES` | `{ alternatives: [{ label, text }] }` distinct versions         | `count` 1 to 5, default 3    |
| `ADAPT`        | `{ text, notes[] }` rewritten for a platform, within its limit  | `platform` required          |

The response wraps the result with `postId`, `baseVersionId`, `editable`,
`provider`, `promptVersion`, `language` (`ar`, `en`, `mixed`, `unknown`) and
the `original` text. Suggestions are not stored.

## Accepting a suggestion (user approval workflow)

1. The client shows `original` next to `result`.
2. If the user accepts, it calls `PATCH /posts/:id` with
   `content: <suggested text>`, `baseVersionId: <from the response>` and
   `source: "AI_ACCEPTED"`.
3. That appends a new `PostVersion` with source `AI_ACCEPTED`. The original
   version stays in the history and can be restored.
4. If the user edited the post in the meantime, the API answers `409` and
   nothing is overwritten. `AI_ACCEPTED` without `baseVersionId` is a `400`.
5. Rejecting a suggestion needs no call. A post in `SCHEDULED` or `ARCHIVED`
   state gets suggestions with `editable: false`.

See also [ai-editing-contract.md](ai-editing-contract.md).

## Provider interface

`AIWritingProvider` has a `name` and `run(request, { signal })`. It returns
`unknown` on purpose: every response goes through `validateAiResult`, which
checks the schema of the operation (types, score range, alternative count,
the platform character limit for `ADAPT`). A bad response becomes a `502`,
a provider that takes longer than `AI_TIMEOUT_MS` becomes a `504`, and
provider error details are never sent to the client.

Limits: posts longer than `AI_MAX_INPUT_CHARS` are refused before the
provider is called, and `count` is capped at 5.

## Prompt versioning

`prompts.ts` holds the versioned templates a model-backed provider uses
(`AI_PROMPT_VERSION`, currently `writing-v2`; see [ai-workflow.md](ai-workflow.md)). The post text is fenced and
labelled as data so it cannot act as instructions. Change a template only
together with the version string; every response reports the version used.

## MockAIProvider

The default and, for now, the only provider (`AI_PROVIDER=mock`). It is
deterministic, offline and rule-based. It fixes mechanics (spaces,
punctuation, common English typos, Arabic tatweel, repeated marks), removes a
few filler words, reshapes text per platform and counts things. It does not
understand meaning, does not translate, and never touches URLs, hashtags or
mentions. It exists so the whole flow, the contracts and the UI can be built
and tested without a key.

## Language tests

Tests cover English, Arabic and mixed drafts, including Arabic punctuation
(`،` `؟`), RTL text next to Latin brand names and hashtags, and the database
flow on an Arabic draft.

## Choosing a real provider (open decision)

Not decided yet. Before picking one, evaluate:

- **Quality**: Modern Standard Arabic, Egyptian Arabic and code-switching, with real posts as test cases.
- **Privacy**: what the vendor stores or trains on, and where data is processed.
- **Cost and limits**: price per post at the expected volume, rate limits.
- **Operations**: latency against `AI_TIMEOUT_MS`, structured JSON output support, outage behavior.
- **Access**: whether a key is available and what it costs to start.

A new provider implements `AIWritingProvider`, is selected in `AiModule`
through `AI_PROVIDER`, keeps its key in the environment only, and must pass
the same validation and the language tests.

## Limitations

- The mock only improves mechanics. Quality of wording needs a real provider.
- Suggestions are computed on request and not cached or logged.
- No per-user rate limit yet (Phase 10).
