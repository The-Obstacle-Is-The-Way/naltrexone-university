# DEBT-558: The Practice Session Page Pieces Its Stage Together From Flags

**Status:** Open — name today's stages and test them; due 2027-01-15
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

The server says which stage a session is in (DEBT-557). The page still works out its own from flags in several hooks: a question, **Review & Submit**, the results, or an exam that is gone. A new case means a new flag, or a second meaning for an old one, and a check of how it mixes with the rest.

This was step 3 of DEBT-557. It waited for a change that adds a stage, or a ref or flag that decides what the page shows. BUG-412's fix adds such a ref.

## Evidence

Paths are under `app/(app)/app/practice/[sessionId]/`.

- **The screen depends on the order of the checks.** `components/practice-session-page-view.tsx` looks for exam results, then a tutor summary, then a review that is loading, has failed or is ready. Whatever is left becomes the question screen. BUG-399's fully answered exam ended up there, as an empty tutor session.
- **Refs decide what a late reply may still change.** `hooks/use-practice-session-page-model.ts` has `completedSessionId`, `resultsSessionId`, `expiryAttemptRef`, `keptRef` and `sessionGenerationRef`. The review hooks add `pendingSubmission` and `pendingReview`.
- **Two stages look the same.** BUG-405's fix gave `completedSessionId` a second meaning: the exam is gone. Such a page holds the same values as one whose results failed to load, apart from the message. So both offer **Try again**, which cannot help an exam that is gone.
- **Combinations get missed.** The review of BUG-405's fix found that leaving at the wrong moment brought the exam back as a review. The review of DEBT-557's fix found several of this kind on leaving and returning.

## Impact

No open bug is known to come from this, apart from that **Try again**. The cost is in each change to the page: someone has to work out the combinations by hand. This page runs the timed exams, where a miss can cost a learner an answer.

## Options

1. One value for the stage, changed by a reducer. Each stage holds only what it needs. The hooks keep their requests and send events. A table test covers every event in every stage.
2. A state machine library. It needs the same table, and adds a dependency for one page.
3. Only the table test, around today's flags. It catches regressions, but the two stages that look the same stay that way.
4. Wait for the next case, as BUG-405's fix did.

## Resolution (decided)

Option 1, chosen by the owner's delegate on 2027-01-01. It goes in by steps, each in its own pull request. Nothing changes for the learner, except in step 2.

1. Name the stages and the events, and test what the page does today for each pair. This is option 3, and changes no production code.
2. Move the end of a session: time up, results on their way, results shown, results that failed to load, and an exam that is gone. An exam that is gone stops offering **Try again**, and keeps its way to the dashboard.
3. Move **Review & Submit** and the question. The view then takes one stage instead of separate flags.

**What stays.** Each request keeps its own guard, key and retries (DEBT-461, DEBT-529). The server judges expiry (BUG-347). A page that the learner leaves and reopens keeps an unsaved choice.

## Verification

- [ ] Step 1. The table covers every event in every stage. It fails if a late reply gets through.
- [ ] Steps 2 and 3. The page's browser tests (`hooks/use-practice-session-page-model*.browser.spec.tsx`) keep their expectations, except for **Try again** on an exam that is gone.
- [ ] Step 3. The refs and flags under Evidence are gone, or hold only one request's own state.
- [ ] Random runs that leave, return and reach zero lose no more choices than before.
- [ ] Steps 2 and 3 each pass [Practice Core Flows](../guides/qa/practice-core-flows.md) on the dev preview before their promotion.

## Related

DEBT-557's other remainder, the old session input of `getNextQuestion`, still waits in the index.
