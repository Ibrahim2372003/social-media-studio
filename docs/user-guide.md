# User Guide

How to use Social Media Studio, feature by feature. The same tutorials ship inside the app on the **Guide** page (`#/guide`), and new users get a guided tour on their first visit (restartable from the Guide page anytime).

## Write a post

Everything starts from the Posts screen.

1. Click **New post**. A draft opens in the writing workspace.
2. Write your text. Arabic, English or mixed: the direction follows each line automatically, or force it with the LTR/RTL buttons.
3. Pick the target platforms. The counter under the editor shows each platform's character limit and turns red when you go over; the API enforces the same limits.
4. Click **Save version**. Every save appends to the version history: older versions are never lost and can be restored.
5. If someone (or another tab) changed the post while you edited, saving answers with a conflict: your text stays in the editor and you can load the latest version to compare.

## Organize with campaigns

Campaigns group related posts so lists stay manageable.

1. Open **Campaigns** and add one with a name and an optional goal.
2. Assign new posts to a campaign when you create them from a filtered list.
3. Use **Posts** on a campaign to see only its posts.
4. Archive a campaign when it ends; restore it anytime. Deleting a campaign keeps its posts, they just lose the grouping.

## Use the AI assistant

The assistant works on the saved version of your draft and never changes anything by itself.

1. Save your draft first; the assistant buttons stay disabled while there are unsaved changes.
2. Pick an operation: **Correct**, **Improve**, **Review**, **Explain**, **Alternatives** or **Adapt**.
3. Text suggestions appear next to your original with a word-level diff. **Accept** saves it as a new version, **Reject** drops it, **Try again** asks for another take.
4. Review and Explain are read-only feedback. Alternatives can be accepted one by one.
5. Accepted suggestions appear in the version history marked as AI, and you can always restore the version before them.

## Schedule and publish

Posts move through DRAFT, READY and SCHEDULED.

1. Mark a finished draft as **READY**. The API checks the content is non-empty, has a platform and fits every limit.
2. To schedule: move to **SCHEDULED** with a date and time. The worker publishes it when the time comes.
3. To publish immediately: use **Publish now**. Retrying after a network error is safe: the same request is replayed instead of publishing twice.
4. You can move a post back to DRAFT to keep editing, or ARCHIVED to put it away.

## Follow deliveries

Each platform gets its own delivery with its own state.

1. While a delivery is pending or waiting to retry, the status refreshes itself every few seconds.
2. Temporary failures retry automatically with backoff until the attempt budget is spent.
3. A failed delivery can be retried by hand with **Retry now**.
4. An ambiguous delivery, where the platform's answer was lost, has **Check outcome**, which asks the platform before posting again, so nothing is published twice.
5. A platform that is not configured (for example a missing LinkedIn token) fails permanently and says so; set the credential and retry.

## Read the analytics

A quick overview computed from your recent posts.

1. See how many posts are in each status and on each platform.
2. Check the average post length and how many drafts exceed a platform limit.
3. Review the next scheduled posts so nothing goes out by surprise.

## The tour and this guide

The Guide page is always available from the top bar.

1. New users get a guided tour on their first visit.
2. Use **Restart the tour** on the Guide page to run it again anytime.
3. This document mirrors the in-app guide for reference outside the app.
