# DEBT-557: The Practice Session Page Has No Named Stage

**Status:** Blocked — build steps 1 and 2 together after #1927 and BUG-399 reach dev
**Priority:** P2
**Date:** 2026-12-30

---

## Summary

When a session has no next question, the page must choose between a tutor's **End session** card, an exam's **Review & Submit** screen and the results. The server can distinguish all three. The page gets `null` for each and also has to guess why some requests failed.

Corrected 2026-12-30: narrowed the bug history, reproduced two-tab failures and added a rollout that keeps already-open pages working.

## Evidence

On December 30, before #1927 and BUG-399, the following reads determined what the page showed.

- `src/application/use-cases/get-next-question.ts:206-246` returns `null` after grading an expired exam or when a search finds every question answered in either mode. A previously ended session already gets `AlreadyEnded`. On reopening a fully drafted exam, a Chromium test got "Tutor Session" and "No more questions found." The view defaults to tutor at `components/practice-session-page-view.tsx:242` under `app/(app)/app/practice/[sessionId]/`.
- `hooks/use-practice-session-page-model.ts:400-431` first asks for results. It treats the bare `CONFLICT` from `get-practice-session-summary.ts:35-36` as "open". Ending an already finished session can give that same bare code (`end-practice-session.ts:34-35`, `finalize-exam-answers.ts:143-147` and `drizzle-practice-session-repository.ts:837,894`).
- `practice-session-page-logic.ts:326-374` also probes for results on a concurrent state change. A test passed the real `StateChangedConcurrently` error to `endSession` and an open-session reply to the probe. "Practice session has not ended" replaced the instruction to retry.
- `get-practice-session-review.ts:74-84,214-227` returns rows for both open and ended sessions. In Chromium, tab A selected an answer and saved it. With tab B's completion simulated between that save and A's review read, A still offered **Submit exam**. A separate test returned ended rows to the navigator and A stayed on a question. Both tests used the use case's replies (`hooks/use-practice-session-review-stage-state.ts:113-128` and `practice-session-page-logic.ts:404-446`).

**Already-open pages.** In two local production builds of Next.js 16.5.2 with different deployment IDs and the same action key, changing only the reply preserved the action ID. After replacing the server, the old Chromium tab received the new stage object without reloading. Feeding that reply to the old loader stored it as a question (`practice/shared/question-flow-actions.ts:186-196`). [Skew Protection](../architecture/environments.md#vercel-skew-protection-analytics-and-budgets) covers ordinary browsers for 12 hours from deployment creation. A newly opened tab can already be outside that window.

## Impact

A learner can see a live question or submission button after an exam ends in another tab. Reloading recovers the results. Opening an unfinished session also waits for a refused summary request before asking for a question.

## Options

A page-only recovery can ask the server again after an empty reply. BUG-256 did that for expiry on first load. A new bootstrap request alone would still leave later loads guessing. Returning the stage with each session question read covers both paths. Opening an already finished session then needs a second read for its results.

## Resolution (decided)

The owner chose steps 1 and 2 in this PR. Recheck the page after #1927 and BUG-399 land. Step 3 waits.

**1. Name the answer.** Add a session action beside `getNextQuestion`. Share selection and grading. Keep the old export, its input and its question, unavailable, empty and error replies for older pages. Keep their summary behavior and Quick Practice intact.

- `question` carries an item with session metadata, including its mode. An unavailable item keeps its place. A requested question can still open when all are answered.
- `all-answered` carries the mode. Show the tutor card or open exam review.
- `over` carries the mode. Load results, including when the expiry finalizer loses to another tab. A failed results read retries results.

Use that first read on opening and the same contract on subsequent loads. Decide before entering the runner (BS-054). Remove the tutor default. A navigator or pre-submit review read must also recognize a committed end from its own session snapshot. Keep completed review available to History and the summary.

**2. Name the refusal.** Use the existing `AlreadyEnded` reason for every already-ended refusal, including both branches of the repository's `end()` and its fake. Only this reason triggers ended-session recovery. Remove both reasonless exceptions from the page and `idempotency-protocol-contract.md`.

**3. Later.** At the next change to how the session page behaves after this fix, model page transitions with a reducer and test every event at every stage. Keep each request's own guard. Retire the old session contract separately, only once older callers can no longer reach it.

**What stays**

- Each surface keeps its own keys, rotation, caching and retries (DEBT-461). Preserve request ordering and mount checks (DEBT-529).
- The server judges expiry (BUG-347). A review read alone never grades an expired exam. Keep [active exam answers secret](../product/practice/exam-answer-secrecy.md).
- A fully answered tutor session stays open until the learner ends it (BUG-399).

## Verification

- [ ] Step 1, use cases and actions. Cover each stage in both modes, an explicit target, an unavailable item, expiry, a competing finalizer, genuine failures and the old clients' exact replies.
- [ ] Step 1, browser. One stage read on opening, with no expected refusal. Cover all three replies on retry and from Review & Submit, stale replies, failed results, ended review and navigator reads, and no default mode.
- [ ] Step 2. Pin the reason in the use case, both repository paths in `practice-session-writes.integration.test.ts` and the fake. Guard against reasonless routing. Check concurrent changes, early expiry and unknown conflicts.
- [ ] In a real browser, answer and finish both modes, let an exam expire and finish from another tab.
- [ ] Record the PR, promotion and verification. Carry the later work into Waiting.

## Related

The stage would have addressed BUG-256 and BUG-399. It supplies the missing mode in BUG-128 and the reload path in BUG-282. Those bugs also needed navigator retention and submit recovery respectively. BUG-125 needed a button and BUG-226 needed the right navigation target.
