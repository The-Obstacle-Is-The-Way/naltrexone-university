# BUG-394: An Empty Session ID Makes a Review Show the Latest Attempt

**Status:** Verifying — closes as Resolved: fixed in #1882, promoted in #1886; due 2026-12-29
**Priority:** P4
**Date:** 2026-12-17

---

## Summary

A review address that names an attempt and also has an empty `sessionId` (`mode=review&sessionId=&attemptId=<id>`) ignores the attempt and shows the learner's latest one, without saying so. An empty ID of either kind can also make the page's ratings and reports fail. No link the app builds has that form.

## Evidence

A review names the learner's answer by its session or its attempt, and a session wins over an attempt. `normalizeReviewIdentifiers` (`app/(app)/app/questions/[slug]/question-page-logic.ts`) applies that rule by asking whether each ID is a string. An empty string is one, so an empty ID counts as a named one.

**The wrong attempt.** With both IDs present and the session's empty, the function drops the attempt. `useQuestionPageModel` and `loadPreviousAttempt` then leave the empty session out of their requests. The server receives neither ID and answers both with the latest attempt, its rule for a review that names neither (`get-question-for-view.ts` and `get-previous-attempt.ts`). Reproduced on 2026-12-17: with `sessionId=""` the question request carried `review: {}`, and without `sessionId` it carried the attempt.

**The refused rating or report.** The page model passes the IDs on with `??`, which keeps an empty string, and the feedback schemas accept only a UUID or nothing (`zUuid.nullish()` in `question-feedback-controller.ts`):

- an empty `sessionId` goes out as `practiceSessionId`, with or without an attempt ID;
- an empty `attemptId` goes out as `attemptId` when no answer on the page supplies one: the review has no saved answer, or **Practice Again** or **Answer as new** cleared it.

**How a learner gets there.** `toQuestionRoute` (`lib/routes.ts`) leaves an empty ID out, so only an edited address has one. `page.tsx` passes it through to the client. Its own test for a session beside an attempt already ignores empty values.

## Impact

A learner who edits a review address can read one attempt as another. It is always their own. They may also be unable to rate or report the question.

## Options

1. **Treat an empty ID as absent in `normalizeReviewIdentifiers`,** before the session's precedence is applied. Every request the page makes takes its IDs from there.
2. **Leave it.** Rejected: the fix is one function and its tests.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-17 after a second agent's challenge.

## Verification

- [x] Red first: in a review with an empty `sessionId` and an attempt ID, `normalizeReviewIdentifiers` keeps the attempt and returns no session ID.
- [x] Red first: an empty `sessionId` alone, an empty `attemptId` alone, and both empty each return neither ID. No empty ID counts as a mixed pair (`normalized` is false), so the development warning stays quiet.
- [x] An empty `attemptId` beside a real session ID keeps the session. When both IDs are real, the session still wins.
- [x] Red first, through the page model: with an empty session ID, the question and saved-answer requests name the attempt, and a rating and a report carry no empty ID. With only an empty `attemptId` and no saved answer, a rating and a report carry none either.
- [x] On the dev preview, before promotion: for a question with an older incorrect attempt and a newer correct one, the older attempt's ID with an empty `sessionId` showed the older attempt (#1886).
- [x] Promoted to production on 2026-12-22 (#1886).

## Related

`docs/product/practice/retries.md` §4, for what a review with neither ID shows, and §7.2, which now says an empty ID counts as absent. BUG-393, the same page.

Corrected 2026-12-22: no claim changed. The evidence is ordered by its two effects, and names `loadPreviousAttempt` as the function's second caller. After a second agent's challenge: named the saved answer's own fallback and the second way an empty attempt ID goes out.
