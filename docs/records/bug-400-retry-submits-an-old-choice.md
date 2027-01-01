# BUG-400: Practice Again Submits a Choice From an Older Revision

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P2
**Date:** 2026-12-30

---

## Summary

After a published question changes, History can show the version the learner answered and offer **Practice Again**. Every choice on that version then fails with "Choice not found."

## Evidence

1. Give a learner a correct standalone answer on revision A. Publish B with its own choice IDs. Keep the correct answer the same and change the stem and a distractor.
2. Open the question from History. A Chromium test using the two review controllers' replies clicked **Practice Again**, chose the old distractor and submitted. The request carried A's choice ID and the original attempt ID.
3. With the same two revisions in the repository fake, `SubmitAnswerUseCase` rejected both A choices with `NOT_FOUND`. The B distractor succeeded.

In `app/(app)/app/questions/[slug]/`, `question-page-client.tsx:219-227,496-506` allows a retry on an updated question. `hooks/use-question-page-model.ts:345-370` resets the answer while keeping the old choices. `question-page-logic.ts:278-298` sends the selected ID. Standalone grading uses the current choices in `src/application/use-cases/submit-answer.ts:90-105`.

## Impact

Every answer fails, whichever choice the learner picks. Sending it again cannot help, since the page keeps the old choices. The learner can follow **Practice the current version** in the update notice instead.

**Answer as new**, offered when a review's saved answer fails to load, led to the same refusal.

## Options

Remove the redundant retry on older versions, or load the current version before offering choices.

## Resolution

The question page offers no retry and no **Submit** on a version since replaced. The update notice's link is the way to answer the current one. When the saved answer fails to load, the error card carries that link in place of **Answer as new**; a withdrawn question, which takes no answers, gets only **Retry load**. The original review stays as it was, and so do retries on a current question, withdrawn questions and exam reviews (`question-page-client.tsx`).

An answer given through the link is a fresh one, with no record that it follows the old attempt. That matches what it is: an answer to a different version.

**What stays.** When a question is updated while its page is open, the page holds the older choices, and its next answer still fails with "Choice not found". **Try again** then loads the current version, which the learner can answer. If the page was opened as a review, **Try again** shows the answered version, with the link to the current one.

## Verification

- [x] The tests failed first. `question-page-client-replaced-version.test.tsx` covers a correct answer, an incorrect one, an item left unanswered, a review with no answer and a saved answer that failed to load. Removing each condition from the fix makes one of them fail.
- [x] `question-page-client-updated-question.browser.spec.tsx` runs the page over the real controllers and use cases: it follows the link and the server grades the choice. It also recovers from an update that arrives while the page is open. The existing tests of current-version retries, provenance, withdrawn questions and exam reviews still pass.
- [x] `tests/e2e/content-change-notices.spec.ts` follows the link on the real stack, and the server grades the choice.
- [x] On the dev preview, a question answered in a session and later on its own took a new answer and graded it. The account holds no question that changed after it was answered, so that case rests on the tests. Promoted on 2027-01-01 (#1937).

## Related

ADR-021, pattern F-12 and BUG-401. This fails even with one tab and one attempt.
