# AI-assisted editing contract (Phase 3 groundwork)

Phase 8 adds the AI provider (see [ai-assistant.md](ai-assistant.md)). Phase 3 fixes the rules the editor and API already follow, so AI suggestions can plug in without changing post storage.

1. A suggestion is never post content. It becomes content only when the user accepts it, which creates a new `PostVersion` with source `AI_ACCEPTED` (the enum value already exists).
2. Every suggestion is tied to the version it was generated from. Applying it sends that id as `baseVersionId` on `PATCH /posts/:id`.
3. If the post has a newer version, the API answers `409` with `currentVersionId`. The client shows the conflict instead of overwriting the user's work.
4. Restoring an old version appends a `RESTORED` version, so history is never rewritten.
5. Only `DRAFT` and `READY` posts are editable. Editing a `READY` post returns it to `DRAFT`.
6. Content limits per platform are checked when a post moves to `READY` or `SCHEDULED`, not while drafting.
7. Accepting a suggestion is `PATCH /posts/:id` with `baseVersionId` and `source: AI_ACCEPTED`. `AI_ACCEPTED` without a base version is rejected with `400`.
