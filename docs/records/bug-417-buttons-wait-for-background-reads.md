# BUG-417: A Practice Page's Buttons Wait for Its Background Reads

**Status:** Resolved — fixed in #1941, verified on the dev preview and promoted in #1945
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

In a practice session the question is on screen, but its choices and **Next** stay off until the page's other reads have been answered too. In an exam the clock runs meanwhile.

## Evidence

Measured on the dev preview on 2027-01-01, during the release check of #1936. The clock read and the read for the question list were held back for 3 seconds each, as a slow connection would.

| | Normal | Both reads held 3 s |
|---|---|---|
| Question on screen | 0.3 s | 0.5 s |
| Choices can be pressed | 0.5 to 0.7 s | 6.9 s |

**Cause.** The pages asked React's `useTransition` whether they were busy. Next.js sends a page's server actions one at a time and keeps a React transition open until the last one is answered. React reports one transition as pending until every overlapping one has ended, and [says it may change that](https://react.dev/reference/react/useTransition). So any other read kept the buttons off, and the waits added up.

**More effects of the same cause,** found while fixing it:

- React also holds back what a page sets inside a transition. Quick Practice never said "Loading question…": the space stayed empty, and after **Next** the old answer stayed with its buttons off.
- After the page had given up on a request, **Try again** and **Submit** stayed off until the server answered that request.
- On the question page, **Practice Again** waited for the rating.
- A link did nothing while an answer, a save or a question was on its way, for up to 15 seconds. A learner who came back to the page meanwhile found it blank.

The code is older than #1932. The page tests could not show it, because their replies came at once and outside Next's queue (DEBT-560).

## Impact

On a good connection, a press in the first 0.2 to 0.4 seconds did nothing. On a slow one, each exam question lost seconds. A read that was never answered kept the buttons off until the page was loaded again.

## Options

1. Let each page count its own requests, and take its code out of React's transitions.
2. Keep the transitions and only count. The page would still hide what it sets, so "Loading question…" would stay missing.
3. Move the reads out of Next's queue, as BUG-412 did for the submission at zero. That is a larger change, and the next read added as a server action would bring the fault back.

## Resolution (decided)

Option 1. `useForegroundRequests` counts the requests the learner is waiting for: a question, an answer and an exam's save. Background reads do not count. What the code sets is now what the learner sees.

**Three things the old wait had hidden.** Two reviews of the built fix found them, and they are corrected with it:

1. A press could land on something the learner had not seen yet. The second of two quick presses on **Next** could land on the next question's choices. And when something appeared above the choices, such as the question list, a press on one of them could land on another. In a tutor session and in Quick Practice a press on a choice is an answer, and it stays. The old code allowed the first when each request took 120 ms, but not at 160 ms, and the second in tutor sessions. A practice page now takes no press for 0.3 seconds after its question has loaded or moved. The keyboard works at once.
2. A learner could leave while an answer was on its way and be back before it was stored. The page then showed the question as unanswered. It now waits for the answer before it reads its question again. If the answer was refused, the question page says so. A session shows the question unanswered again, and Quick Practice goes on to one that has no answer yet.
3. In an exam that is opened again, **Next** skipped the answered questions until the question list had arrived. **Next** now waits for the list.

**What looks different.** Quick Practice says "Loading question…" when it opens and after **Next**, as sessions did already.

**What stays.**

- Next still sends one request at a time, so an answer or a save waits behind a background read that was sent first. The buttons show that, but the wait is real. If those reads take longer than the request may, the page says "Request timed out" and offers **Try again**. Option 3 would end it.
- The Practice page can count one answer too few if it opens in the moment an answer takes to be stored. A bookmark pressed just before a link can look unset to a learner who is back within half a second. Both are right the next time the page reads them.

## Verification

- [x] `app/(app)/app/waiting-for-a-reply.browser.spec.tsx`, with the page's requests queued as Next queues them: nine of its first ten tests failed before the fix. The tenth checks that sending an answer does not say "Loading question…". Eight others cover points 2 and 3 above, and each fails without its correction.
- [x] `practice-view-second-press.browser.spec.tsx`: for 0.3 seconds after a question has loaded, or has moved because something appeared above it, a press reaches neither a choice nor a button. In a review's runs with a real mouse and finger, no second press chose, answered or skipped anything.
- [x] `app/(app)/app/leaving-a-page.browser.spec.tsx`: a learner who returns before the reply to an answer finds the page working. Before the fix it stayed hidden.
- [x] `use-foreground-requests.browser.spec.tsx`: busy until the last of the page's own requests has ended, also after a failure, and not during a background one.
- [x] `tests/e2e/exam-timing.spec.ts`, in the real app: the choices work while the clock read waits, and the next request waits for it. A link works while a save waits, and another page's request then overtakes it. Both tests fail on the code before the fix.
- [x] On the dev preview on 2027-01-02, with two background reads each answered 3 seconds late, the choices took a press 0.8 seconds after **Resume session** was clicked; before the fix it was 6.9. **Next** pressed twice moved one question on and chose nothing. A link pressed while an answer was being sent opened at once, and the answer was stored on return. Promoted the same day (#1945).

## Related

BUG-412 is another effect of Next's queue.
