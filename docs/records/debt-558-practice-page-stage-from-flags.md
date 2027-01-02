# DEBT-558: The Practice Session Page Pieces Its Stage Together From Flags

**Status:** Verifying — the Practice check on the dev preview and promotion remain; due 2027-01-15
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

The server says which stage a session is in (DEBT-557). The page still works out its own from flags in several hooks: a question, **Review & Submit**, the results, or an exam that is gone. A new case means a new flag, or a second meaning for an old one, and a check of how it mixes with the rest.

A table of tests now makes that check: it says what the page shows after each event in each stage. Three faults came up while it was prepared, two in the review of their fix, and one in a last review. All six are fixed.

This was step 3 of DEBT-557. It waited for a change that adds a stage, or a ref or flag that decides what the page shows. BUG-412's fix added such a ref.

## Evidence

Paths that begin with `components/` or `hooks/` are under `app/(app)/app/practice/[sessionId]/`.

- **The screen depends on the order of the checks.** `components/practice-session-page-view.tsx` looks for exam results, then a tutor summary, then a review that is loading, has failed or is ready. Whatever is left becomes the question screen. BUG-399's fully answered exam ended up there, as an empty tutor session.
- **Refs decide what a late reply may still change, what a return opens, and whether zero sends a second submission.** `hooks/use-practice-session-page-model.ts` has `currentSessionIdRef`, `sessionGenerationRef`, `completedSessionId`, `resultsSessionId`, `expiryAttemptRef` and `keptRef`, and since the fix `endedVisitsRef`. The review hooks add `pendingSubmission`, `pendingReview` and `latestPostExamReviewRequestIdRef`.
- **State decides the rest.** The page model has `serverExpiry`, which also holds the choice from a refused save, and since the fix `goneSessionId`. The question flow has `sessionMode` and `loadState`. The review hooks have `summary`, `review`, `reviewLoadState`, `isInReviewStage`, `isReviewQuestionActive`, `pendingExamSummary` and `examResultsSubstage`.
- **Two stages looked the same (fixed).** BUG-405's fix gave `completedSessionId` a second meaning: the exam is gone. Such a page held the same values as one whose results failed to load, apart from the message. So both offered **Try again**, which cannot help an exam that is gone. After **Next** or **Mark for review** the question stayed, with its buttons. When the page learned it on the review screen, that screen stayed: it offered **Submit exam** and no **Return to dashboard**.
- **The same fact was held twice (fixed).** The question held its mark, and so did the list for **Review & Submit**. Suppose the reply to **Mark for review** was lost after the learner had left the page, and the question had an unsaved choice. On return the page kept the question and read the list again. The button then offered **Mark for review**, though the server and the list had the mark.
- **A late error showed on a page that had moved on (fixed).** Suppose the learner left while a request was on its way, and came back. The page loaded what it needed again. If the first request then failed, its error message stood where "Loading question…" should be, until the new reply arrived. This happened with a save of time alone, with the end of a tutor session, and with the submission of an exam that is gone.
- **A page could say "Loading question…" for good (fixed).** Suppose another tab submitted the exam, this page learned it from a late save while its own question still loaded, and the results could not be read. The page did not know yet that this was an exam, took it for a tutor session, and offered no **Try again**.
- **The page said "No more questions found." for a moment (fixed)** when a question opened from **Review & Submit**.
- **The choice on the screen could be lost at zero (fixed).** Suppose the learner pressed **Mark for review** on a question with a saved choice, left before the reply came, returned to another question, and chose an answer there. If the refused mark was the first to say that time was up, the page submitted the first question with the second one's choice. The server refused that, and the new choice was lost.
- **Combinations get missed.** The review of BUG-405's fix found that leaving at the wrong moment brought the exam back as a review. The review of DEBT-557's fix found several of this kind on leaving and returning.

## Impact

Five of the faults were small: buttons that could not work, a mark that the learner had to set again, an error message or a wrong sentence that the question soon replaced, and, rarely, a page that the learner had to load again. The sixth could cost a learner their last choice, but only if a mark took several seconds just as time ran out. The larger cost was in each change to the page: someone had to work out the combinations by hand. This page runs the timed exams, where a miss can cost a learner an answer.

## Options

1. One value for the stage, changed by a reducer. Each stage holds only what it needs. The hooks keep their requests and send events. A table test covers every event in every stage.
2. A state machine library. It needs the same table, and adds a dependency for one page.
3. Only the table test, around today's flags, and a value of its own for an exam that is gone. It catches regressions and ends that **Try again**. The next flag still needs a check by hand.
4. Wait for the next case, as BUG-405's fix did.

## Resolution (built 2027-01-02)

The owner's delegate decided on 2027-01-01 to do first what options 1 and 3 share, and to let the result choose between them. The table is `practice-session-stages-exam.browser.spec.tsx` and `practice-session-stages-tutor.browser.spec.tsx`, in the page's folder. It names 42 stages and ten events, and tests 228 pairs of them. What the page waits for is held back, so that each late reply has its turn. 115 of the pairs run a second time: the server has done the request before the event, and only the reply is late, so it knows nothing of the event. Where two replies are on their way, both orders must end in the same stage, unless the page has given up on the first. In an exam, the learner's choice must be stored or still on the page after each pair, unless another tab ended the exam or its time had been up for more than 15 seconds.

**Option 3 followed, not the reducer.** On its first run four pairs were wrong. They, and the buttons of an exam that is gone, had the first three causes marked fixed under Evidence, and none of these needed a reducer. Option 1 would move code that holds unsaved choices. What it was for, the table now does: it shows what a change does to every other stage. A change that adds a stage, or another request that can end a session, brings option 1 back.

**The fixes.**

1. The server's `NOT_FOUND` for a session has a reason of its own, `practice_session_not_found`, which a missing question does not have. Every request that reads or changes the session goes through `hooks/use-session-requests.ts`. (A rating or a report only names it.) The first one to hear that reason closes the page, which then offers only the way to the dashboard (R45).
2. A request that saves an answer's time, or ends the session, shows its error only in the visit that sent it (`forThisVisit` in `hooks/use-practice-session-page-model.ts`). A question or review that the page keeps for the learner's return still shows it.
3. Each time the list arrives, the question takes its mark from it.
4. A late reply that an exam has ended leads to its results, or to **Try again**, also while the page does not know yet that it is an exam.
5. Without a question on it, the page says "Loading question…" as soon as the learner opens one.
6. A refused mark says that time is up only while its question is on the page. Another question waits for the page's own zero, and goes in with its own choice.

Fifty mistakes were planted one at a time, in the page's older guards and in the first five fixes. An independent reviewer chose 23 of them. The two files with the tables notice 37, and other page tests 11. The last two change nothing that a learner could meet.

**What stays.** Each request keeps its own guard, key and retries (DEBT-461, DEBT-529). The server judges expiry (BUG-347). A page that the learner leaves and reopens keeps an unsaved choice. If they pressed **Next** before they left, and its save is slow, the page still goes on to the next question when they are back.

## Verification

- [x] The table covers these 228 pairs, and fails if a late reply gets through (2027-01-02). This record says which option follows, and why.
- [x] An exam that is gone offers **Return to dashboard**, and nothing that would act on the exam, wherever the page learns of it (2027-01-02).
- [x] The table has no exceptions. The browser tests of the page and the clock (`hooks/use-practice-session-page-model*.browser.spec.tsx`, `hooks/use-exam-timer*.browser.spec.tsx`) and `tests/e2e/exam-timing.spec.ts` keep their expectations, except for **Try again** on an exam that is gone (2027-01-02).
- [x] Random exams that leave, return and reach zero on a bad network lose a last choice only if its submission arrives more than 15 seconds late, as before (BUG-412): 2,800 exams and 500 tutor sessions on 2027-01-02. In 400 more, a second tab could end the exam first, and then that submission counted (R40). They ran before the sixth fix, and did not meet that fault. 500 more, with slow marks in their last seconds, did: without that fix the page lost a choice in 14 of them, with it in none. The runner imitates Next's internals, so it is not in the repository. It is in `.git/claude-ops/practice-session-fuzz/` of the clone that built it, with instructions.
- [ ] The fix passes [Practice Core Flows](../guides/qa/practice-core-flows.md) on the dev preview before its promotion.

Corrected 2027-01-01: the record knew one small fault. It now names three, and says why the lost mark and the early error message happen.

Corrected 2027-01-02: the review of the fix found two more, a page that could load for good and a wrong sentence for a moment. The record now names five.

Corrected 2027-01-02, after the last review: it named only faults that lose no answer. The sixth can lose one.

## Related

DEBT-557's other remainder, the old session input of `getNextQuestion`, still waits in the index.
