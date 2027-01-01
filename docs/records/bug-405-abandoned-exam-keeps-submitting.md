# BUG-405: A Tab Left on an Abandoned Exam Submits It Forever

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P3
**Date:** 2026-12-31

---

## Summary

A page still showing an exam that the learner abandoned kept its countdown. At zero it submitted the exam, heard that it does not exist, and tried again every 5 seconds until someone closed the tab.

Corrected 2026-12-31 after an independent challenge: one tab is enough to cause it, **Try again** would have hung after zero, and three claims were too broad. Corrected again after a review of the built fix: leaving while a submission was unanswered brought the exam back as a review, and its owner resumes an exam from the Practice page, not the dashboard.

## Evidence

Found during the release check of 2026-12-31. After a second tab abandoned an exam, the first tab's **Next** said "Practice session not found", and its clock kept running. One tab can do it too: choose an answer, leave the exam, abandon it, and go back to the old page, which Next.js has kept.

In a Chromium test of the page, the exam ran out and the server answered `NOT_FOUND` to everything. The page sent 133 submissions in 11 minutes, each with a new idempotency key, and read the clock after each one. It showed "Practice session not found" beside "Time is up. Submitting your exam." An independent run got the same numbers.

Abandoning deletes the session (`discard` in `src/adapters/repositories/drizzle-practice-session-repository.ts`), so no retry can succeed. `app/(app)/app/practice/[sessionId]/hooks/use-exam-timer.ts` retries every refused submission after a pause. `use-practice-session-page-model.ts` turned a refused clock read into "no answer", so the timer could not tell a lost connection from an exam that is gone. The pause dates from #1561 (2026-10-19). Nothing else in the app repeated a request without a limit then; the clock read of BUG-407 now does, until the server answers.

## Impact

Nothing was lost, because the learner chose to abandon the exam. A forgotten tab kept calling the server and the database, and its two messages contradicted each other. Browsers slow a hidden tab's timers and can stop them, so the real number of calls varies.

## Options

1. When the clock read answers `NOT_FOUND`, close the exam on the page: no question, no clock, and a way out. That read asks only about the session, so the learner has no such exam.
2. Stop retrying when the submission itself answers `NOT_FOUND`. That can also mean the final answer's question is missing. The server drops that answer after the grace period and grades the exam, so this retry has to stay.
3. Limit the number of retries. A learner whose connection returns late would then be left on an error instead of their results.

## Resolution (decided)

Option 1. The page uses the lock it already has for a session that is over, so no late reply can reopen the exam or submit it again, even if the learner leaves and returns in between. It shows the error with **Try again** and **Return to dashboard**. It also reads the clock when the learner returns to it, so an old page closes its exam then, before zero. On a return after zero it first sends the last answer, as it must for an exam that still exists. The server refuses it, and the clock read that follows closes the exam (BUG-407).

**What stays**

- An open **Review & Submit** has no clock. An abandoned exam left there neither closes by itself nor repeats anything.
- The server gives the same answer when another account has signed in. The page then drops a choice that was not saved yet. The exam is safe. Once its owner has signed back in, they can resume it from the Practice page, or leave this page and return. **Try again** on it only says that the session has not ended.
- A signed-out tab also retries, because signing in again lets the submission through. From the code, Clerk refreshes a tab that sees a sign-out, and the app sends it to sign-in. That was not tested.

## Verification

- [x] Page tests that failed first (`use-practice-session-page-model-abandoned-exam.browser.spec.tsx`): one submission at zero, closing on return before and after zero, a review that had failed to load, **Try again**, and leaving while a submission is unanswered. One more test checks that a late answer leaves the next session alone. The cached-page suite covers one tab.
- [x] Removing any part of the fix fails one of those tests. A failed clock read, a refused draft and an early refusal still retry (`use-practice-session-page-model-timer.browser.spec.tsx`).
- [x] On the dev preview, an exam abandoned in a second tab, and one abandoned in the same tab and reopened with Back, both showed "Practice session not found" and a way out. Neither sent another submission. Promoted on 2027-01-01 (#1937).

## Related

BUG-347 made the server the judge of expiry. DEBT-557 named the page's stages and left a reducer for the next change to this page's behavior. This fix was that change. The owner's delegate deferred the reducer again on 2026-12-31, because rewriting the page's state in the same change would have made a small fix hard to review. It was to wait for a change that adds a stage, or a ref or flag that decides what the page shows. This fix adds neither, but BUG-412's adds such a ref. So the reducer now has a record of its own, DEBT-558.
