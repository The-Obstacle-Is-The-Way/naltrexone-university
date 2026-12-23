# BUG-395: A Resubmitted Practice Answer Shows the Old Result

**Status:** Verifying — every check is recorded; ready to close
**Priority:** P3
**Date:** 2026-12-22

---

## Summary

In a review, a learner starts a new answer and the submit fails. If they press **Submit** again and it succeeds, the page can replace the new result with the answer they were reviewing. A wrong answer can read as "Correct".

## Evidence

- `useQuestionPagePreviousAttempt` (`app/(app)/app/questions/[slug]/hooks/use-question-page-previous-attempt.ts`) loads the saved answer in an effect that runs when the page's load status becomes `ready`.
- The page keeps one status for loading the question and for submitting an answer. A failed submit sets it to `error`, and the next successful one sets it to `ready` (`submitSelectedAnswer`, `question-page-logic.ts`). The effect takes that for a fresh load, and `loadPreviousAttempt` overwrites the choice and the result.
- A submit that succeeds the first time escapes only because React holds its `loading` back. The status is set inside an async transition, which React shows once the submit ends, so the page goes from `ready` to `ready` and the effect does not run.

Reproduced on 2026-12-22 by rendering `QuestionPageClient` and answering wrong. With no failed submit, every review below shows the new result and loads the saved answer once. After one failed submit, a second one that succeeds loads it again:

|The review names|The new answer starts from|The page ends on|
|---|---|---|
|An attempt, answered correctly|**Practice Again**|The old answer, "Correct"|
|An attempt whose saved answer failed to load|**Answer as new**|The old answer, "Correct"|
|A tutor session's item left unanswered|**Try Again**|"You did not answer this question during this session.", with no trace of the new result|
|Neither ID|**Practice Again**|The new result, after a second "Loading review…"|
|Neither ID, with no saved answer|The open question|The same|

If that second load fails instead, any of them ends on "Could not load your previous answer." above the new verdict, with the question hidden. An exam's review hides **Try Again**, so only **Answer as new** exposes it.

**Which reviews name an ID.** Every session review names its session, and the dashboard's recent activity names an attempt. A new answer from a review is stored outside the session, so the server still answers with the old one. History's Questions tab and bookmarks name neither, and the server answers with the latest attempt, which is by then the new one.

**A second way.** The error card stays up while the second submit runs, and its **Try again** still works. Next.js runs server actions one at a time, so a reload pressed then waits for the submit and shows the old answer. If the submit takes over 10 seconds, the reload times out first, and the page ends on "Question not found." above the new verdict (run with a simulated queue).

## Impact

- The new answer is saved, and the page is wrong until the learner opens that attempt. What they do next on the wrong page is recorded against the old attempt: a further retry names it as its parent, and, from reading the code, a rating or a report names it too.
- It needs a submit that fails and is sent again, such as after a timeout.

## Options

1. **Stop loading the saved answer once the learner has started a new one.** **Practice Again** and **Answer as new** already clear the review's state (`resetReviewHydrationState`); the effect would respect that until the question loads again. It adds a flag that each question load must clear, and it misses the last row, where the learner presses neither.
2. **Keep the submit's status apart from the question's load status,** so a submit cannot look like a load. It covers every row. The page can still show the two as one, so the error card and its **Try again** read as before.
3. **Load the saved answer whenever the question object changes, and ignore the status.** The least code, and it covers every row. Rejected: it rests wholly on each response being a new object, and starting a reload would no longer cancel a saved-answer request already running.
4. **Leave it.** Rejected: a wrong answer must not read as correct.

## Resolution (decided)

Option 2, decided on 2026-12-22 by the building session after a second agent's challenge. It removes the cause, inside `useQuestionPageModel`:

- The model keeps a status for the question and one for the submit. The saved answer follows the question's alone.
- The page shows the question's status until it is `ready`, then the submit's. Every status a question load reports also clears the submit's, so **Try again** clears the error as it did.

For the second way, a new submit clears the last error as it starts, so **Try again** goes with it, and a submit that fails again shows and announces its error afresh. The clearing happens outside the submit's transition. Hiding the card while the page is pending, as the pricing dialog does (BUG-322), would hide a timeout: Next.js keeps a transition pending until the server answers its action, however long after the page's own limit.

## Verification

- [x] Red first, through `QuestionPageClient`: after **Practice Again**, a failed submit and a successful one, the page shows the new result and loads the saved answer once.
- [x] Red first: the same after **Answer as new**, for a session item left unanswered, and for a review with no saved answer.
- [x] Red first: the error card, with its **Try again**, hides while a second submit runs and returns if that one fails too.
- [x] Red first, with a stand-in for Next.js's router: a submit that times out shows its error while the server still holds the request.
- [x] **Try again** after a failed submit still reloads the question and its saved answer, tested with a new question object for each response, as the server sends. **Retry load** still recovers a failed review.
- [x] BUG-393's Back link and BUG-394's empty-ID tests pass unchanged.
- [x] On a local production build, 2026-12-22, a temporary Playwright spec aborted one submit after **Practice Again** and sent it again. With `main`'s hook the page loaded the saved answer again and showed the old "Correct". With the fix it showed the new "Incorrect" and did not load it. **Try again** brought the saved answer back, and a submit the server never answered showed its timeout.
- [x] On the dev preview, 2026-12-23, before promotion: one submit was made to fail in the browser, then sent again. After **Practice Again**, a wrong answer showed "Incorrect", and the page did not load the saved "Correct" again. After **Answer as new**, the new answer and its result stayed. **Try again** and **Retry load** still brought the saved answer back.
- [x] Released on 2026-12-23: the fix is #1888, promoted in #1892, and production serves that release. No failed submit was forced in production, because that would record test answers there.

## Related

BUG-393, whose challenge found this. `docs/product/practice/retries.md` §6, the retry contract.

Corrected 2026-12-22: ran **Answer as new** and the review with no ID, added the unanswered session item and the review with no saved answer, named which links are affected, and explained why a first submit escapes. After a second agent's challenge: corrected what a **Try again** pressed during a submit does and what the wrong page goes on to record, and added option 3. After a third agent's review of the fix: the error clears when a submit starts, rather than hiding while the page is pending.
