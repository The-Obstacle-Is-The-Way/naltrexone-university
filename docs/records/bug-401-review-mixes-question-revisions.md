# BUG-401: Review Can Pair an Older Question With a Newer Explanation

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P2
**Date:** 2026-12-30

---

## Summary

A review by slug looks up the latest attempt twice. If the learner answers an updated question in another tab between those reads, the page can explain a different version from the one it shows.

## Evidence

History and Bookmarks link to a review without an attempt or session ID (`history/components/history-questions-tab.tsx:518-522` and `bookmarks/page.tsx:142-147` under `app/(app)/app/`). Under `src/application/use-cases/`, `get-question-for-view.ts:120-124` and `get-previous-attempt.ts:99-110` each select the latest attempt. In `questions/[slug]/hooks/`, `use-question-page-model.ts:137-175,229-241` and `use-question-page-previous-attempt.ts:94-108` run the two reads in order.

1. In a controller test with repository fakes, answer published revision A. Publish B with a different stem, distractor and explanation. Open History review and let the first read select A.
2. Add a standalone attempt on B before the second read. It returns B's explanation and a correct choice ID missing from A.
3. A Chromium test gave the two replies to the question page. It showed A's stem and choices beside B's explanation. A fresh first read selected B.

## Impact

A learner can study the wrong feedback. Reloading after the other tab finishes gives a consistent review.

## Options

Return the reviewed attempt ID with the question and use it for the second read, or load both parts together.

## Resolution

The question's read now says which attempt it shows: `review.attemptId`, or `null` when the learner has none (`get-question-for-view.ts`). When the address names no attempt or session, the page asks for that attempt's result instead of searching for the latest again. The server's log of these reads now has `hasAttemptId` true. With no attempt the page asks for nothing, so an answer given meanwhile in another tab waits for the next load. Reviews that name an attempt or a session already read one answer, and keep their rules (`use-question-page-previous-attempt.ts`). A page still open after a rollback can hear from an older release, which names no attempt. It then asks for the latest, as before.

Next.js keeps one page per question, whatever the rest of its address. So a review could start with what another review of the same question had left there. An independent review of this fix found that it let those leftovers show: for about half a second, the newer question stood beside the older explanation and a disabled **Try Again**. Each review now has its own state (the key in `question-page-client.tsx`), and so does answering outside a review.

## Verification

- [x] `question-page-client-updated-question.browser.spec.tsx` reproduces the two-tab order over the real controllers and use cases, and failed first. The page now shows one version's stem, choices, selection and explanation, from History and from Bookmarks.
- [x] `get-question-for-view.test.ts` checks the attempt named for the latest answer, a named attempt, a session item, an omitted or unanswered item, no answer, another learner's attempt and an exam in progress. A corrected key does not change which attempt is named, and the tests of its notice pass unchanged.
- [x] `question-page-client-updated-question.browser.spec.tsx` also opens a question from Bookmarks after a session's review of it, while other reads wait. That test failed first. A production build of the page shows only the newer version, and shows it sooner than the live code.
- [x] On the dev preview, a question answered differently in a session and later on its own showed each review its own answer. The account holds no question that changed after it was answered, so that case rests on the tests. Promoted on 2027-01-01 (#1937).

## Related

ADR-021 and BUG-400. This happens during review, before a retry.
