# DEBT-558: The Practice Session Page Pieces Its Stage Together From Flags

**Status:** Open — fix the three faults that its table shows; due 2027-01-15
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

The server says which stage a session is in (DEBT-557). The page still works out its own from flags in several hooks: a question, **Review & Submit**, the results, or an exam that is gone. A new case means a new flag, or a second meaning for an old one, and a check of how it mixes with the rest.

This was step 3 of DEBT-557. It waited for a change that adds a stage, or a ref or flag that decides what the page shows. BUG-412's fix adds such a ref.

## Evidence

Paths that begin with `components/` or `hooks/` are under `app/(app)/app/practice/[sessionId]/`.

- **The screen depends on the order of the checks.** `components/practice-session-page-view.tsx` looks for exam results, then a tutor summary, then a review that is loading, has failed or is ready. Whatever is left becomes the question screen. BUG-399's fully answered exam ended up there, as an empty tutor session.
- **Refs decide what a late reply may still change, what a return opens, and whether zero sends a second submission.** `hooks/use-practice-session-page-model.ts` has `currentSessionIdRef`, `sessionGenerationRef`, `completedSessionId`, `resultsSessionId`, `expiryAttemptRef` and `keptRef`. The review hooks add `pendingSubmission`, `pendingReview` and `latestPostExamReviewRequestIdRef`.
- **State decides the rest.** The page model has `serverExpiry`, which also holds the choice from a refused save. The question flow has `sessionMode` and `loadState`. The review hooks have `summary`, `review`, `reviewLoadState`, `isInReviewStage`, `isReviewQuestionActive`, `pendingExamSummary` and `examResultsSubstage`.
- **Two stages look the same.** BUG-405's fix gave `completedSessionId` a second meaning: the exam is gone. Such a page holds the same values as one whose results failed to load, apart from the message. So both offer **Try again**, which cannot help an exam that is gone. When the page learns it on the review screen, that screen stays: it offers **Submit exam** and no **Return to dashboard**.
- **The same fact is held twice.** The question holds its mark, and so does the list for **Review & Submit**. Suppose the reply to **Mark for review** is lost after the learner has left the page, and the question has an unsaved choice. On return the page keeps the question and reads the list again. The button then offers **Mark for review**, though the server and the list have the mark.
- **A late reply changes a page that has moved on.** Suppose the learner leaves while a request is on its way, and comes back. The page loads what it needs again. If the first request then fails, its error message stands where "Loading question…" should be, until the new reply arrives. This happens with a save of time alone, with the end of a tutor session, and with the submission of an exam that is gone.
- **Combinations get missed.** The review of BUG-405's fix found that leaving at the wrong moment brought the exam back as a review. The review of DEBT-557's fix found several of this kind on leaving and returning.

## Impact

Three small open faults are known to come from this: that **Try again**, the lost mark, and the early error message. Pressing **Mark for review** again puts the button right, and the question replaces the message. The cost is in each change to the page: someone has to work out the combinations by hand. This page runs the timed exams, where a miss can cost a learner an answer.

## Options

1. One value for the stage, changed by a reducer. Each stage holds only what it needs. The hooks keep their requests and send events. A table test covers every event in every stage.
2. A state machine library. It needs the same table, and adds a dependency for one page.
3. Only the table test, around today's flags, and a value of its own for an exam that is gone. It catches regressions and ends that **Try again**. The next flag still needs a check by hand.
4. Wait for the next case, as BUG-405's fix did.

## Resolution (decided)

The owner's delegate decided on 2027-01-01 to do first what options 1 and 3 share, and to let the result choose between them. The table is built: `practice-session-stages-exam.browser.spec.tsx` and `practice-session-stages-tutor.browser.spec.tsx`, in the page's folder. It names 41 stages and ten events, and tests the 218 pairs that can happen. What the page waits for is held back, so that each late reply has its turn. Where two replies are on their way, both orders must end in the same stage. Twelve mistakes were planted in the page's guards, and the table notices eleven. Two guards prevent the last one, and an older test notices when both are gone.

**Option 3 follows, not the reducer.** 214 pairs are right. The four wrong ones, and the buttons of an exam that is gone, have the three causes named under Evidence, and none of these needs a reducer. Option 1 would move code that holds unsaved choices. What it was for, the table now does: it shows what a change does to every other stage. A change that adds a stage, or another request that can end a session, brings option 1 back.

What is left, as one pull request:

1. Give an exam that is gone a value of its own, wherever the page learns of it. The page then offers only the way to the dashboard.
2. Let a request report only to the visit that sent it.
3. Take a question's mark from the list, so that the button and the list cannot differ.

Each turns its `notYet` or `it.fails` into an ordinary expectation. Nothing else changes for the learner.

**What stays.** Each request keeps its own guard, key and retries (DEBT-461, DEBT-529). The server judges expiry (BUG-347). A page that the learner leaves and reopens keeps an unsaved choice.

## Verification

- [x] The table covers every event in every stage, and fails if a late reply gets through (2027-01-02). This record says which option follows, and why.
- [ ] An exam that is gone offers **Return to dashboard**, and nothing that would act on the exam, wherever the page learns of it.
- [ ] No `notYet` is left in the table. The browser tests of the page and the clock (`hooks/use-practice-session-page-model*.browser.spec.tsx`, `hooks/use-exam-timer*.browser.spec.tsx`) and `tests/e2e/exam-timing.spec.ts` keep their expectations, except for **Try again** on an exam that is gone.
- [ ] Random exams that leave, return and reach zero on a bad network lose a last choice only if its submission arrives more than 15 seconds late, as now (BUG-412). The runner imitates Next's internals, so it is not in the repository. It is in `.git/claude-ops/practice-session-fuzz/` of the clone that built it, with instructions.
- [ ] The fix passes [Practice Core Flows](../guides/qa/practice-core-flows.md) on the dev preview before its promotion.

Corrected 2027-01-01: the record knew one small fault. It now names three, and says why the lost mark and the early error message happen.

## Related

DEBT-557's other remainder, the old session input of `getNextQuestion`, still waits in the index.
