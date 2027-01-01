# BUG-405: A Tab Left on an Abandoned Exam Submits It Forever

**Status:** Open — close the exam in that tab once the server says it is gone
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

Abandoning an exam in one tab leaves another tab on that exam counting down. At zero the old tab submits the exam, hears that it does not exist, and tries again every 5 seconds until someone closes it.

## Evidence

Found during the release check of 2027-01-01. After a second tab abandoned an exam, the first tab's **Next** said "Practice session not found", and its clock kept running.

In a Chromium test of the page, the exam ran out and the server answered `NOT_FOUND` to everything. The page sent 133 submissions in 11 minutes, each with a new idempotency key, and read the clock after each one. It showed "Practice session not found" beside "Time is up. Submitting your exam."

Abandoning deletes the session (`discard` in `src/adapters/repositories/drizzle-practice-session-repository.ts:801`), so no retry can succeed. `app/(app)/app/practice/[sessionId]/hooks/use-exam-timer.ts` retries every refused submission after a pause. `use-practice-session-page-model.ts` turns a refused clock read into "no answer", so the timer cannot tell a lost connection from an exam that is gone. The pause dates from #1561 (2026-10-19). No other request in the app repeats on its own.

## Impact

Nothing is lost, because the learner chose to abandon the exam. A forgotten tab keeps calling the server and the database, and its two messages contradict each other. Browsers slow the timers of a hidden tab, but do not stop them.

## Options

1. When the clock read answers `NOT_FOUND`, show that error the way the page shows any failed read: no question, no clock, and a way out. That read asks only about the session, so its `NOT_FOUND` has one meaning.
2. Stop retrying when the submission itself answers `NOT_FOUND`. That can also mean the final answer's question is missing. The server drops that answer after the grace period and grades the exam, so this retry has to stay.
3. Limit the number of retries. A learner whose connection returns late would then be left on an error instead of their results.

## Resolution (decided)

Option 1. The page also reads the clock when the learner returns to the tab, so a stale tab closes its exam then, before zero. **Try again** reads the session once more.

## Verification

- [ ] Page tests that fail first: at zero, one submission and one clock read; on returning to the tab, the same message without waiting for zero.
- [ ] A failed clock read, a refused draft and an early refusal still retry.
- [ ] After promotion, abandon an exam in a second tab and return to the first.

## Related

BUG-347 made the server the judge of expiry. DEBT-557 named the page's stages, and its reducer stays in Waiting.
