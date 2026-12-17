# BUG-394: An Empty Session ID Makes a Review Show the Latest Attempt

**Status:** Open
**Priority:** P4
**Date:** 2026-12-17

---

## Summary

A review address that names an attempt and also has an empty `sessionId` (`mode=review&sessionId=&attemptId=<id>`) ignores the attempt and shows the learner's latest one, without saying so. No link the app builds has that form.

## Evidence

- `normalizeReviewIdentifiers` (`app/(app)/app/questions/[slug]/question-page-logic.ts`) drops the attempt when both IDs are strings, and an empty string is one. The page model then leaves the empty session ID out of its request, so the server receives neither and answers with the latest attempt, its rule for a review that names neither (`get-question-for-view.ts`).
- The page's server component already makes the same choice, but only when both values are non-empty (`page.tsx`). So the client's own check matters only for an empty value.
- **Reproduced on 2026-12-17** with a temporary browser test, not in the tree: with `sessionId=""` the question request carried `review: {}`, and without `sessionId` it carried the attempt.
- In any review with an empty `sessionId`, with or without an attempt ID, the empty ID also goes out with a rating or a report as `practiceSessionId`, which the controller's schema (`zUuid.nullish()`) rejects. This one is read from the code.
- `toQuestionRoute` (`lib/routes.ts`) leaves an empty ID out, so only an edited address reaches this.

## Impact

A learner who edits a review address can read one attempt as another. It is always their own. They also cannot rate or report the question.

## Options

1. **Treat an empty ID as absent in `normalizeReviewIdentifiers`,** for both IDs, as `page.tsx` does. It also fixes the rating and the report.
2. **Leave it.** Rejected: the fix is one function and its tests.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-17 after a second agent's challenge.

## Verification

- [ ] Red first: in a review with an empty `sessionId` and an attempt ID, `normalizeReviewIdentifiers` keeps the attempt and returns no session ID.
- [ ] With an empty `sessionId` and no attempt ID, it returns no session ID.
- [ ] Regression guard, already green: an empty `attemptId` beside a real session ID keeps the session.

## Related

`docs/product/practice/retries.md` §4, for what a review with neither ID shows. BUG-393, the same page.
