# BUG-399: A Fully Answered Exam Reopens as an Empty Tutor Session

**Status:** Open — open its review screen instead
**Priority:** P2
**Date:** 2026-12-29

---

## Summary

A learner answers every question of an exam and has not submitted it yet. If they then reload the page, resume it from the practice page or open it in a second tab, the exam seems to be gone. The page says "Tutor Session", "Explanations shown after each answer." and "No more questions found."

The same card appears when time runs out on the "Review & Submit" screen and the learner then opens a question from its list.

## Evidence

Seen on 2026-12-29 in a real browser, against a local production build of `main` and of the capacity audit's branch.

**Reopening a fully answered exam** of three questions:

1. Start an exam, choose an answer for every question, and go back to question 1 so that all of them are saved.
2. Reload the page, or choose **Resume session** on the practice page, which says "Exam mode • 3/3 answered".
3. The empty tutor card appears, without the timer or the question buttons.
4. **End session** opens the "Review & Submit" screen, with every answer still there.

**Opening a question after the time ran out,** in an exam of two questions:

1. Answer both, open "Review & Submit" and stay there until the time is over.
2. Open a question from the list. The server grades the exam, but the page shows the empty tutor card.
3. Reload the page, and the results appear.

The cause:

- `GetNextQuestionUseCase` returns `null` in both cases. It looks for the first unanswered question, and in an exam a saved choice counts as an answer, so a fully answered exam has none. An exam whose time is over is graded first, and then has no next question either.
- On its first load, the page asks for the session's summary. An active session answers with a conflict, and only then does the page load a question. If that is `null`, it asks for the summary once more (`recoverBootstrapSummaryAfterNullQuestion` in `use-practice-session-page-model.ts`, BUG-256). The first exam is still active, so it has none.
- A question opened later has no such second step: after a `null`, the page asks for nothing. So it never shows the second exam's summary, which exists by then.
- The page learns the session's mode from the question it loads. Without one, `practice-session-page-view.tsx` falls back to the tutor title.

The browser test `keeps the generic empty state when expired-exam recovery still reports an active session` expects this card.

## Impact

- No answer is lost, and the exam can still be submitted.
- The learner cannot tell that. The page names the wrong mode, and both its buttons say **End session**.
- The exam's time keeps running unseen, and nothing happens when it runs out. The answers are graded when the learner next submits or opens the exam.

## Options

- **A. Open the review screen (recommended).** When the first load finds no question and the session is an active exam, load the review that **End session** loads now. It lists every question, opens any of them and submits. Only the page changes.
- **B. Return a question from the server.** `GetNextQuestionUseCase` would return the last question of a fully answered exam. That keeps the timer and the buttons, but it changes what `null` means wherever the next question is read.

Either way, an exam question that is opened later and comes back empty must lead to the results, as on the first load.

With option A:

- The learner still sees no clock. The review screen has none, and the server records the deadline as the exam's end, however late it is submitted (BUG-255).
- A fully answered tutor session must keep its card. Loading the review for a tutor session ends it, and a reload must not.

## Verification

- [ ] A browser test, failing first: a fully answered exam opens on "Review & Submit" after a load.
- [ ] A browser test, failing first: a question opened from the review after the time ran out leads to the results.
- [ ] A browser test: a fully answered tutor session stays active after a load.
- [ ] In a real browser: reload, resume and a second tab, with the exam then submitted.

## Related

- BUG-255: the review screen has no clock.
- BUG-256: the same card after an exam expired, fixed for the first load.
