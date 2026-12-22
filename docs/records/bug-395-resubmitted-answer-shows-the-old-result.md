# BUG-395: A Resubmitted Practice Answer Shows the Old Result

**Status:** In Progress — option 2, the submit keeps its own status
**Priority:** P3
**Date:** 2026-12-22

---

## Summary

In a review, a learner starts a new answer and the submit fails. If they press **Submit** again and it succeeds, the page can replace the new result with the answer they were reviewing. A wrong answer can read as "Correct".

## Evidence

- `useQuestionPagePreviousAttempt` (`app/(app)/app/questions/[slug]/hooks/use-question-page-previous-attempt.ts`) loads the saved answer in an effect that runs when the page's load status becomes `ready`.
- The page keeps one status for loading the question and for submitting an answer. A failed submit sets it to `error`, and the next successful one sets it to `ready` (`submitSelectedAnswer`, `question-page-logic.ts`). The effect takes that for a fresh load, and `loadPreviousAttempt` overwrites the choice and the result.
- A submit that succeeds the first time escapes only by timing. Its `loading` is set inside an async transition, which React holds back until the submit ends, so the page goes from `ready` to `ready` and the effect does not run.

Reproduced on 2026-12-22 by rendering `QuestionPageClient` and answering wrong. With no failed submit, every review below shows the new result and loads the saved answer once. After one failed submit, the second submit loads it again:

|The review names|The new answer starts from|The page ends on|
|---|---|---|
|An attempt, answered correctly|**Practice Again**|The old answer, "Correct"|
|An attempt whose saved answer failed to load|**Answer as new**|The old answer, "Correct". If it fails to load again: "Could not load your previous answer." above the new verdict, with the question hidden|
|A session item left unanswered|**Try Again**|"You did not answer this question during this session.", with no trace of the new result|
|Neither ID|**Practice Again**|The new result, after a second "Loading review…"|
|Neither ID, with no saved answer|The open question|The same. If the load fails: "Could not load your previous answer." above the new verdict, with the question hidden|

**Which reviews name an ID.** Every session review names its session, and the dashboard's recent activity names an attempt. A new answer from a review is stored outside the session, so the server still answers with the old one. History's Questions tab and bookmarks name neither, and the server answers with the latest attempt, which is by then the new one.

**A second way to mix the two.** The error card stays up while the second submit runs, and its **Try again** stays enabled. Pressed then, it reloads the question and the saved answer. If the submit ends after them, the page shows the new verdict beside the old choice.

## Impact

- The new answer is saved. Only the page is wrong, until the learner opens that attempt.
- It needs a submit that fails and is sent again, such as after a timeout.

## Options

1. **Stop loading the saved answer once the learner has started a new one.** **Practice Again** and **Answer as new** already clear the review's state (`resetReviewHydrationState`); the effect would respect that until the question loads again. It adds a flag that each question load must clear, and it misses the last row, where the learner presses neither.
2. **Keep the submit's status apart from the question's load status,** so a submit cannot look like a load. It covers every row. The page can still show the two as one, so the error card and its **Try again** read as before.
3. **Leave it.** Rejected: a wrong answer must not read as correct.

## Resolution (decided)

Option 2, decided on 2026-12-22 by the building session. It removes the cause, and changes only `useQuestionPageModel`:

- The model keeps a status for the question and one for the submit. The saved answer follows the question's alone.
- The page shows the question's status until it is `ready`, then the submit's. Each question load clears the submit's status, so **Try again** clears the error as it does now.

The second way to mix the two has its own fix: **Try again** is disabled while a submit runs, as the bottom bar's buttons are. A submit ends within its timeout, so the button always comes back.

## Verification

- [ ] Red first, through `QuestionPageClient`: after **Practice Again**, a failed submit and a successful one, the page shows the new result and loads the saved answer once.
- [ ] Red first: the same after **Answer as new**, for a session item left unanswered, and for a review with no saved answer.
- [ ] Red first: **Try again** cannot be pressed while a second submit runs.
- [ ] **Try again** after a failed submit still reloads the question and its saved answer, and **Retry load** still recovers a failed review.
- [ ] BUG-393's Back link and BUG-394's empty-ID tests pass unchanged.
- [ ] On the dev preview, before promotion: a submit that fails and is sent again shows the new result.

## Related

BUG-393, whose challenge found this. `docs/product/practice/retries.md` §6, the retry contract.

Corrected 2026-12-22: ran **Answer as new** and the review with no ID, added the unanswered session item and the review with no saved answer, named which links are affected, and explained why a first submit escapes. Found that **Try again** stays enabled while a submit runs.
