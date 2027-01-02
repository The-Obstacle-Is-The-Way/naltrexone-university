# DEBT-558: The Practice Session Page Pieces Its Stage Together From Flags

**Status:** Open — name today's stages and test them; due 2027-01-15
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
- **Two stages look the same.** BUG-405's fix gave `completedSessionId` a second meaning: the exam is gone. Such a page holds the same values as one whose results failed to load, apart from the message. So both offer **Try again**, which cannot help an exam that is gone.
- **The same fact is held twice.** The question holds its mark, and so does the list for **Review & Submit**. Suppose the reply to **Mark for review** is lost after the learner has left the page, and the question has an unsaved choice. On return the page keeps the question and reads the list again. The button then offers **Mark for review**, though the server and the list have the mark.
- **A late reply changes a page that has moved on.** Suppose the learner leaves an exam while a save of time alone is on its way, and comes back. The page loads its question again. If the save fails meanwhile, its error message stands where "Loading question…" should be, until the question arrives.
- **Combinations get missed.** The review of BUG-405's fix found that leaving at the wrong moment brought the exam back as a review. The review of DEBT-557's fix found several of this kind on leaving and returning.

## Impact

Three small open faults are known to come from this: that **Try again**, the lost mark, and the early error message. Pressing **Mark for review** again puts the button right, and the question replaces the message. The cost is in each change to the page: someone has to work out the combinations by hand. This page runs the timed exams, where a miss can cost a learner an answer.

## Options

1. One value for the stage, changed by a reducer. Each stage holds only what it needs. The hooks keep their requests and send events. A table test covers every event in every stage.
2. A state machine library. It needs the same table, and adds a dependency for one page.
3. Only the table test, around today's flags, and a value of its own for an exam that is gone. It catches regressions and ends that **Try again**. The next flag still needs a check by hand.
4. Wait for the next case, as BUG-405's fix did.

## Resolution (decided)

Step 1 first, which options 1 and 3 share. The owner's delegate decided this on 2027-01-01. The record's challenge knew one small fault and called the rest of option 1 a lot for it, in code that holds unsaved choices. So what step 1 shows decides between option 3 and steps 2 and 3. Each step is a pull request of its own.

1. Name the stages and the events, and test what the page does today for each pair. This changes no production code. A pair that is wrong today gets its own bug record, not an expectation.
2. Move the end of a session to the reducer: time up, results on their way, results shown, results that failed to load, and an exam that is gone.
3. Move **Review & Submit** and the question. The view then takes one stage instead of separate flags.

Either way, an exam that is gone stops offering **Try again** and keeps its way to the dashboard. Nothing else changes for the learner.

**What stays.** Each request keeps its own guard, key and retries (DEBT-461, DEBT-529). The server judges expiry (BUG-347). A page that the learner leaves and reopens keeps an unsaved choice.

## Verification

- [ ] Step 1. The table covers every event in every stage. It fails if a late reply gets through. This record then says which option follows, and why.
- [ ] An exam that is gone offers **Return to dashboard** and no **Try again**.
- [ ] Steps 2 and 3. The browser tests of the page and the clock (`hooks/use-practice-session-page-model*.browser.spec.tsx`, `hooks/use-exam-timer*.browser.spec.tsx`) and `tests/e2e/exam-timing.spec.ts` keep their expectations, except for **Try again** on an exam that is gone.
- [ ] Steps 2 and 3. Random exams that leave, return and reach zero on a bad network lose a last choice only if its submission arrives more than 15 seconds late, as now (BUG-412). The runner imitates Next's internals, so it is not in the repository. It is in `.git/claude-ops/practice-session-fuzz/` of the clone that built it, with instructions.
- [ ] Step 3. The refs and state under Evidence are gone, or hold only one request's own state.
- [ ] Steps 2 and 3 each pass [Practice Core Flows](../guides/qa/practice-core-flows.md) on the dev preview before their promotion.

Corrected 2027-01-01: the record knew one small fault. It now names three, and says why the lost mark and the early error message happen.

## Related

DEBT-557's other remainder, the old session input of `getNextQuestion`, still waits in the index.
