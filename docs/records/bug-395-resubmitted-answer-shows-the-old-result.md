# BUG-395: A Resubmitted Practice Answer Shows the Old Result

**Status:** Open
**Priority:** P3
**Date:** 2026-12-22

---

## Summary

In a review, a learner presses **Practice Again**, answers, and the submit fails. If they press **Submit** again and it succeeds, the page replaces the new result with the answer they were reviewing. A wrong answer can read as "Correct".

## Evidence

- `useQuestionPagePreviousAttempt` (`app/(app)/app/questions/[slug]/hooks/use-question-page-previous-attempt.ts`) loads the saved answer in an effect that runs whenever the page's load status returns to `ready`.
- The page keeps one status for loading the question and for submitting an answer. A failed submit sets it to `error`, and the next successful one sets it to `ready` (`submitSelectedAnswer`, `question-page-logic.ts`). The effect takes that for a fresh load, and `loadPreviousAttempt` overwrites the choice and the result.

Reproduced on 2026-12-22 by rendering `QuestionPageClient` as a History review whose saved answer is correct, then answering wrong after **Practice Again**:

|Submits that fail first|Saved-answer loads|Verdict shown|
|---|---|---|
|None|1|Incorrect|
|One|2|Correct|

Found by the second agent that challenged BUG-393, reading the code. `Answer as new` takes the same path; it was not run.

## Impact

- The new answer is saved, and History lists it. Only the page is wrong, until the learner opens that attempt.
- A review that names neither ID asks for the latest attempt, which is by then the new one, so it should not show the old result (not run).
- It needs a submit that fails and is sent again, such as after a timeout.

## Options

1. **Stop loading the saved answer once the learner has started a new one.** **Practice Again** and **Answer as new** already clear the review's state (`resetReviewHydrationState`); the effect would respect that until the question loads again.
2. **Keep the submit's status apart from the question's load status,** so a failed submit cannot look like a load. It removes the cause, and changes what the error card and its **Try again** read.
3. **Leave it.** Rejected: a wrong answer must not read as correct.

## Verification

- [ ] Red first, through `QuestionPageClient`: after **Practice Again**, a failed submit and a successful one, the page shows the new result and loads the saved answer once.
- [ ] The same after **Answer as new**.
- [ ] **Try again** after a failed submit still reloads the question and its saved answer.

## Related

BUG-393, whose challenge found this. `docs/product/practice/retries.md` §6, the retry contract.
