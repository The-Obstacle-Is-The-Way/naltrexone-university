# BUG-399: A Fully Answered Exam Reopens as an Empty Tutor Session

**Status:** Resolved — fixed in #1929, verified on the dev preview and promoted in #1930
**Priority:** P2
**Date:** 2026-12-29

---

## Summary

A learner answers every question of an exam and has not submitted it yet. If they then reload the page, resume it from the practice page or open it in a second tab, the exam seems to be gone. The page says "Tutor Session", "Explanations shown after each answer." and "No more questions found."

Opening a question from **Review & Submit** after time runs out also leaves the learner on an empty page instead of showing the results.

## Evidence

Observed on 2026-12-29 in a real browser on local production builds of `main` and the capacity branch. These steps describe those builds.

**Reopening a fully answered exam** of three questions:

1. Start an exam, choose an answer for every question, and go back to question 1 so that all of them are saved.
2. Reload the page, or choose **Resume session** on the practice page, which says "Exam mode • 3/3 answered".
3. The empty tutor card appears, without the timer or the question buttons.
4. **End session** opens the "Review & Submit" screen, with every answer still there.

**Opening a question after the time ran out,** in an exam of two questions:

1. Answer both, open "Review & Submit" and stay there until the time is over.
2. Open a question from the list. The server grades the exam, but the page shows the empty tutor card.
3. Reload the page, and the results appear.

On the affected build:

- `GetNextQuestionUseCase` returns `null` in both cases. It looks for the first unanswered question, and in an exam a saved choice counts as an answer, so a fully answered exam has none. An exam whose time is over is graded first, and then has no next question either.
- On its first load, the page asks for the session's summary. An active session answers with a conflict, and only then does the page load a question. If that is `null`, it asks for the summary once more (`recoverBootstrapSummaryAfterNullQuestion` in `use-practice-session-page-model.ts`, BUG-256). The first exam is still active, so it has none.
- A question opened later has no such second step: after a `null`, the page asks for nothing. So it never shows the second exam's summary, which exists by then.
- The page learns the session's mode from the question it loads. Without one, `practice-session-page-view.tsx` falls back to the tutor title.

Corrected 2026-12-30. After `41777b79d`, opening a question after expiry keeps the **Exam Session** heading and **Review & Submit** button. The page is still empty and the results are missing. The wrong tutor heading still appears on a fresh load of a fully answered exam.

The former browser test `keeps the generic empty state when expired-exam recovery still reports an active session` expected this card.

## Impact

- No answer is lost, and the exam can still be submitted.
- On reload the page names the wrong mode, and both its buttons say **End session**.
- An active exam keeps running unseen. The server grades it on submission or the next session read that checks expiry. After an expired jump, the results already exist but the learner has to reload to see them.

## Resolution (decided)

Keep the server’s rule for finding the next unanswered item. Returning the last item instead would change the meaning of that read for every caller. Recover the session on the page when no item comes back (R42).

- Recheck the summary. If the session is still active, read the review without invoking the tutor end action. Open **Review & Submit** for an exam and keep the existing end card for a tutor. Ordinary navigation in a known tutor session needs no extra read.
- Corrected 2026-12-30. A page change alone cannot tell whether another tab submitted between those reads. The review now includes the end time when the session is over. Show the summary in that case. If that read fails, offer a retry without a second submit button. This uses data the server already loaded.
- A second tab can finish the exam before a question or navigator read returns. Treat a completed exam as final even if fetching results fails. A targeted question read can return no item only after grading an expired exam. A request for the next unanswered item can also find an active exam with every answer saved.
- Ignore a late response after a newer question request. Retry from the visible question if it still holds a choice. A stale retry flag in the first local patch could have discarded it after a second failure. A browser test reproduced that before the flag was removed.
- The review screen still has no clock. The server owns the deadline (BUG-255).

## Verification

- [x] Browser tests failed first for a fully answered exam, an expired jump from review and a failed read while reopening a fully answered tutor session. All passed with the fix. See R42 and `use-practice-session-page-model-reentry.browser.spec.tsx`.
- [x] The same suite covers a competing submission, a results retry after the server reports an ended exam, a stale response, a retry after a failed save and the absence of an automatic end action on reload.
- [x] Opening a question after expiry or another tab’s submission offered **Review & Submit** again when results failed to load. A navigator retry could also leave the question editable. The browser cases failed before the fix. The finalizer now reports the same typed conflict as a question read if it finds the session already ended. Its retry test verifies that only the first answer was graded.
- [x] Browser tests caught races in the branch. A question read that graded the exam could arrive after the clock hit zero. The page now accepts that result. A late review of a still-active exam or a failed read can no longer stop the timer’s retry.
- [x] In the first fix, retrying a failed **Next** could stop automatic submission if the connection failed again at zero. The browser test saw only one attempt. Retrying the question directly while the clock is running let the next submission show the summary.
- [x] On 2026-12-31 after #1929, reload and resume on the dev preview both reopened the fully answered exam in review. A second tab and a separate browser saw the saved choices. One tab submitted while the other waited for review. All three showed the same results. Opening a question after expiry from review also showed results.
- [x] Promotion #1930 passed the build, migration and deployment checks. The live domain served the tested tree and the production health check passed.

## Related

- BUG-255: the review screen has no clock.
- BUG-256: the same card after an exam expired, fixed for the first load.
