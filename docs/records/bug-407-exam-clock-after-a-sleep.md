# BUG-407: The Exam Clock Can Show Too Much Time After a Sleep

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P3
**Date:** 2026-12-31

---

## Summary

If a phone or laptop sleeps during an exam, the clock can show too much time afterward, by up to the length of the sleep. It stays wrong until the next question or the next return to the page.

## Evidence

Found by the random exam runs written for #1932, whose description names one form of it as a known limit. No record held it until now.

1. The page counts down with `performance.now()` (`app/(app)/app/practice/[sessionId]/hooks/use-exam-timer.ts`). [MDN](https://developer.mozilla.org/docs/Web/API/Performance/now) says only browsers on Windows seem to keep that clock running during a sleep. Elsewhere the countdown is wrong after a sleep until the server says how much time is left.
2. The page asked the server once, when the learner returned. A device that has just woken often has no network yet. In a Chromium test, a 30-minute exam slept for 20 minutes and that one read failed. The clock then showed 29 minutes instead of 9, and nothing asked again.
3. The clock was also wrong when no return event fired, and when an answer sent before the sleep arrived after it.
4. Found by the review of this fix on 2027-01-01: when a learner came back just after zero, the page asked for the time before it sent their last choice. The server takes that choice for 15 seconds, so a slow reply could cost them that answer.

The tests simulate a sleep: the wall clock moves on and `performance.now()` does not. No real device was put to sleep.

## Impact

A learner could plan with time they did not have and run out with questions unanswered. The server's deadline never moved, and saved answers were safe. Item 4 could lose a choice that was not saved yet.

## Options

1. Compare the browser's two clocks. The wall clock runs on during a sleep, so when it has moved ahead, ask the server until it answers.
2. Count down with the wall clock. Changing the computer's time would then change the time left, which BUG-347 fixed.
3. Ask the server at regular intervals. That adds reads to every exam, and BUG-398 has just cut them.

## Resolution (decided)

Option 1. After a sleep the page asks every 5 seconds until the server answers. It notices any sleep of more than two seconds since the page opened, even one while a question was loading or the learner was on another page. It ignores an answer that took more than the 10 seconds a read may take. A read that fails without a sleep is not repeated.

These repeats wait while an earlier read hangs. Next sends a page's server actions one at a time, so a pile of reads would hold back the learner's next save. A new question, a return from another page of the app and a refused submission at zero still ask at once. So does a return to the browser tab, unless a read less than 10 seconds old is under way.

When the page finds no time left, it sends the learner's last choice before it asks for the time again. That rule now sits where every clock read starts (`resync` in `use-exam-timer.ts`). The reads themselves moved to `exam-timing-reads.ts`.

**What stays.** The clock shows the old time until the server answers, normally within seconds of the network coming back. If the exam ended while the device slept, the page learns that from the same answer, so the last choice waits for it too. Once the page knows that the time is up, no earlier request can hold that choice back: BUG-412 moved the submission out of Next's queue.

## Verification

- [x] `use-exam-timer-sleep.browser.spec.tsx` and `use-practice-session-page-model-sleep.browser.spec.tsx`: 13 of their 20 tests fail on the old clock. Removing any part of the fix fails at least one test.
- [x] 2,000 random exam runs of leaving, returning, slow or lost requests, sleep and time running out. The old clock ended wrong in three of them, the new one in none.
- [x] `tests/e2e/exam-timing.spec.ts` does it in the real app: it blocks the clock reads, holds `performance.now()` back and unblocks the reads. On the old clock it fails.
- [x] On the dev preview, with the browser's clock set back 30 seconds, as after a sleep, the timer was right again after 3.6 seconds. No real device was put to sleep. Promoted on 2027-01-01 (#1937).

## Related

BUG-347 made the server the judge of expiry. BUG-405 changed the same reads.
