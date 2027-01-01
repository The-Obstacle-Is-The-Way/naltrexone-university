# BUG-412: A Slow Request Can Hold Back an Exam's Last Answer

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

If another request was still on its way when an exam's time ran out, the final submission waited for it. When that request took too long, the server dropped the learner's last choice.

## Evidence

Found on 2027-01-01 by the independent review of BUG-407's fix, in a production build with Next's real queue and fake data.

1. The learner picks an answer 5 seconds before zero. It is not saved yet.
2. They return to the tab 2 seconds before zero, and the page asks for the time. That request takes 20 seconds.
3. At zero the page says it is submitting the exam. The submission reaches the server 18 seconds after zero. The server takes the last choice for 15 seconds (R7), so it drops it.

Without step 2 the submission arrives within a second of zero, and the choice counts.

Next sends a page's server actions one at a time, so any earlier request could hold the submission back: a clock read, the navigator's read, a bookmark or a save. In 3,000 random exams on a deliberately bad network, 847 lost a choice, and 163 of those submissions had waited for one of the four.

BUG-407's fix covers only requests that would start after zero.

## Impact

One answer at most: the last choice, if it was not saved yet. It needed a request that took more than 15 seconds plus the time left, so a bad connection in the last seconds of an exam. Earlier answers were saved already.

## Options

1. Send the final submission with `fetch` to a route handler. Nothing in Next's queue can hold it back.
2. Skip the clock read on a return in the last 15 seconds if the device has not slept. This covers clock reads only.
3. Move the reads to route handlers, which Next recommends for reads. Saves and bookmarks could still hold the submission back.
4. Make the grace period longer. Everyone would get more time after zero.

## Resolution (decided)

Option 1, for the submission at zero. The page sends it to `POST /api/practice/exam-submission`, which calls the same controller as the server action. ADR-011 now says when a request needs a route of its own, and what such a route must check.

- **Same release.** The request names the release its page came from, as Next's own requests do, so Skew Protection covers it.
- **Same site.** Next checks that a server action comes from this site. A route does not get that check, so the handler makes it.
- **A retry does not wait either.** It used to follow a clock read, which Next's queue can also hold back. It now comes about 5 seconds after a failed submission at the latest, even if the clock has not answered. There is none if the clock says that time is left or that the exam is gone (BUG-405).
- **A new order of replies.** The server can now refuse an earlier save because the exam is over, before or after the submission's own answer arrives. The page shows the first results it gets and leaves them alone.
- **Results at once.** Something else can end the exam first, such as another tab. The submission at zero then gets the results instead of a refusal. The page would otherwise ask for them in Next's queue.

The learner's own **Submit exam** stays a server action. Their choices are saved by then, and in Next's queue nothing they do next can overtake it. The first version of this fix moved it too, and its independent review found two faults. A page opened before the release could no longer submit, because Next leaves an unused action out of the build. And a submission that had timed out could still arrive, and end an exam the learner had gone back to.

**What stays.**

- A learner who comes back more than 15 seconds after zero still loses an unsaved choice, by R7.
- The question list under the scores is still a server action. If the stuck request outlasts the list's own 10 seconds, the list says "Request timed out. Please try again." **Review Answers** works once the connection does.
- The page keeps the first results with one more ref (`resultsSessionId` in `use-practice-session-page-model.ts`). DEBT-557 named that as the sign to replace this page's flags with a reducer. DEBT-558 now tracks that.

## Verification

- [x] `tests/e2e/exam-timing.spec.ts` holds a clock read forever before zero. Without the fix the exam never submits. With it the last choice counts.
- [x] `use-practice-session-page-model-late-answers.browser.spec.tsx`: a save, a question or a mark refused before or after the results arrive does not lose or replace them.
- [x] `use-exam-timer.browser.spec.tsx`: a retry comes after 5 seconds while the clock read hangs.
- [x] `use-practice-session-page-model-review-stage.browser.spec.tsx`: the learner's own submission does not use the route.
- [x] `exam-submission.test.ts` and `app/api/practice/exam-submission/route.test.ts`: the request, its failures, and a request from another site.
- [x] The case under Evidence again, in a production build with the fix: the submission reaches the server 0.8 seconds after zero, and the last choice counts.
- [x] `finalize-exam-answers-conflicts.test.ts`: the submission at zero gets the results of an exam that something else has ended.
- [x] 800 random exams around zero on a bad network: 69 lose the last choice instead of 96, and all 69 submissions reached the server more than 15 seconds after zero. Half of the learners see their results within 2.8 seconds instead of 9.8.
- [x] 360 exams on a real Postgres. Each got its submission together with either a save and a mark, or a second submission. Every stored choice was graded, the last choice won over an earlier save, and each exam ended once.
- [x] On the dev preview, with another request held open, the submission went out within 0.1 seconds of zero with `x-deployment-id`, and the last choice was graded. With the first one lost, a second went out after 6 seconds. On the live site on 2027-01-01 at 18:30Z, a signed-out submission got Clerk's 404 before it reached the route. Promoted on 2027-01-01 (#1937).

## Related

BUG-407 (the clock after a sleep), R7 in `docs/product/business-rules.md`.
