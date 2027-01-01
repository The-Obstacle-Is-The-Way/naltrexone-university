# DEBT-557: The Practice Session Page Has No Named Stage

**Status:** Resolved — fixed in #1932 and #1933, verified on the dev preview and promoted in #1935
**Priority:** P2
**Date:** 2026-12-30

---

## Summary

With no next question, the learner needs a tutor’s **End session** card, an exam’s **Review & Submit** screen or the results. The server knows which one. The old question action returned `null` for all three. An unexplained refusal could also send the page looking for results.

Corrected 2026-12-31: rechecked the record after #1927 and #1929, narrowed the bug history and reproduced the risk to already-open pages. Step 3 first waited for the next change to this page's behavior, and BUG-405’s fix was that change. The owner's delegate deferred it again, until a change adds a stage or a flag, because a rewrite would have hidden that small fix.

## Evidence

On dev after #1927 and #1929 (BUG-399), reopening a fully answered exam and opening an expired question from review both worked in Chromium. #1929 removed the tutor default and handled completed exam reviews. #1927 supplied reasons for exam finalization and marking. Three gaps remained.

- Under `src/application/use-cases/`, `get-next-question.ts:210-246` returned `null` for exhaustion in either mode and after grading an expired exam. Previously ended sessions already got `AlreadyEnded`. Under `app/(app)/app/practice/[sessionId]/`, `hooks/use-practice-session-page-model.ts:396-416,465-494` opened a fully answered exam with four reads. A refused summary, an empty question and a second refused summary preceded review. The test now expects one stage read and one review.
- The navigator checked `endedAt` only for exams (`practice-session-page-logic.ts:434`). Given a completed tutor review in Chromium, it left the question open and made zero requests for results.
- In `practice-session-page-logic.ts:307-357`, a test passed the real `StateChangedConcurrently` error to `endSession`. The page asked for results and replaced the retry instruction with "Practice session has not ended". Ending an already finished session could still return a bare `CONFLICT` from `end-practice-session.ts:34-35`, `drizzle-practice-session-repository.ts:837-841,894-898` or `fake-practice-session-repository.ts:479-483`.

**Already-open pages.** In two local Next.js 16.5.2 production builds with different deployment IDs and the same action key, changing the reply preserved the action ID. After replacing the server, the old Chromium tab received the new stage object without reloading. The old loader stored it as a question (`practice/shared/question-flow-actions.ts:191-204`). [Skew Protection](../architecture/environments.md#vercel-skew-protection-analytics-and-budgets) covers ordinary browsers for 12 hours from deployment creation. A newly opened tab can already be outside that window.

## Impact

A learner could see an open question after finishing in another tab or get misleading instructions after a competing write. Reloading recovers the current session. Every unfinished session also waited for a refused results request before loading.

## Options

A page-only recovery has to ask again. A separate opening check leaves later loads guessing. Returning the stage with each session question read covers both. Opening an already finished session costs one additional read before results.

## Resolution (decided)

The owner chose steps 1 and 2 for this PR. Step 3 waits.

**1. Name the answer.** Add `getSessionQuestion` beside `getNextQuestion`. Share selection and grading. Keep the old export, its input and its question, unavailable, empty and error replies for older pages. Keep their summary behavior and Quick Practice intact.

- `question` carries an item with session metadata, including its mode. An unavailable item keeps its place. A requested question can still open when all are answered.
- `all-answered` carries the mode. Show the tutor card or open exam review.
- `over` carries the mode. Load results, including when the expiry finalizer loses to another tab. A failed results read retries results.

Use that first read on opening and the same contract on subsequent loads. Decide before entering the runner (BS-054). Honor a committed end from the navigator or pre-submit review in either mode. Keep completed review available to History and the summary.

**2. Name the refusal.** Use the existing `AlreadyEnded` reason for every already-ended refusal, including both branches of the repository's `end()` and its fake. Only this reason triggers ended-session recovery. Remove both reasonless exceptions from the page and `idempotency-protocol-contract.md`.

**3. Later.** When a change would add a stage, or a ref or flag that decides what the page shows, model page transitions with a reducer and test every event at every stage. Keep each request's own guard. Retire the old session contract separately, only once older callers can no longer reach it.

**What stays**

- Each surface keeps its own keys, rotation, caching and retries (DEBT-461). Preserve request ordering and mount checks (DEBT-529).
- The server judges expiry (BUG-347). A review read alone never grades an expired exam. Keep [active exam answers secret](../product/practice/exam-answer-secrecy.md).
- A fully answered tutor session stays open until the learner ends it (BUG-399).

## Verification

- [x] Step 1, use cases and actions. Cover each stage in both modes, an explicit target, an unavailable item, expiry, a competing finalizer, genuine failures and the old clients' exact replies.
- [x] Step 1, browser. One stage read on opening, with no expected refusal. Cover all three replies on retry and from Review & Submit, stale replies, failed results, ended review and navigator reads, and no default mode.
- [x] Step 2. Pin the reason in the use case, both repository paths in `practice-session-writes.integration.test.ts` and the fake. Guard against reasonless routing. Check concurrent changes, early expiry, unknown conflicts and retrying failed results after a refusal.
- [x] Local Chromium. Answered and finished both modes, ended each from a second tab and returned to results. Let the clock run out on a question and on Review & Submit. An exam opened on the previous release kept both choices and submitted once after a local deployment swap without a reload.
- [x] Put step 3 and retirement of the older session contract in Waiting.
- [x] Review of the built change. Leaving the page and returning could show an empty session instead of loading, drop a choice made just before zero, cover the question with an earlier error or lose **Review & Submit**. Fixed and tested, with four older bugs. A mark in flight on leaving kept **Mark for review** disabled. An exam whose last question was withdrawn could offer no way to submit. After a late return, slow reads could use up the seconds left to submit a choice. A fully answered exam whose review failed to load on opening offered no way to submit.
- [x] On 2026-12-31, all 25 steps of [Practice Core Flows](../guides/qa/practice-core-flows.md) passed in both modes on the dev preview of the promoted commit. An exam that ran out of time scored the choice not yet sent. After a second tab ended a tutor session, the first tab’s next answer led to the summary. Leaving during a save and coming back worked for answers, marks, starting, ending and submitting.
- [x] #1935 took #1932 and #1933 to production that day. The public pages, health check and sign-in redirects worked, and the logs showed no warning or error. BUG-398’s check, due 2027-01-12, covers real practice traffic.

## Related

The stage would have addressed BUG-256 and BUG-399. It supplies the missing mode in BUG-128 and the reload path in BUG-282. Those bugs also needed navigator retention and submit recovery respectively. BUG-125 needed a button and BUG-226 needed the right navigation target.
