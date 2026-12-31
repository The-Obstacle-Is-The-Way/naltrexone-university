# BUG-400: Practice Again Submits a Choice From an Older Revision

**Status:** Open — offer a retry on the current revision
**Priority:** P2
**Date:** 2026-12-30

---

## Summary

After a published question changes, History can show the version the learner answered and offer **Practice Again**. Every choice on that version then fails with "Choice not found."

## Evidence

1. Give a learner a correct standalone answer on revision A. Publish B with its own choice IDs. Keep the correct answer the same and change the stem and a distractor.
2. Open the question from History. A Chromium test using the two review controllers' replies clicked **Practice Again**, chose the old distractor and submitted. The request carried A's choice ID and the original attempt ID.
3. With the same two revisions in the repository fake, `SubmitAnswerUseCase` rejected both A choices with `NOT_FOUND`. The B distractor succeeded.

In `app/(app)/app/questions/[slug]/`, `question-page-client.tsx:219-227,496-506` allows a retry on an updated question. `hooks/use-question-page-model.ts:345-370` resets the answer while keeping the old choices. `question-page-logic.ts:278-298` sends the selected ID. Standalone grading uses the current choices in `src/application/use-cases/submit-answer.ts:90-105`.

## Impact

The learner can follow **Practice the current version** in the update notice instead.

## Options

Remove the redundant retry on older versions, or load the current version before offering choices.

## Resolution (decided)

Use the existing current-version link on superseded reviews. Keep the original review intact and keep retries on current questions.

## Verification

- [ ] Reproduce the rejected choice first. Check both **Practice Again** and **Try Again** on superseded answers and the retry offered after a failed review load.
- [ ] Follow the link and submit a current choice. Check current-version retries, provenance, withdrawn questions and exam review.
- [ ] Link the standalone retry fix PR, separate from the DEBT-557 audit. Record its promotion and browser check.

## Related

ADR-021, pattern F-12 and BUG-401. This fails even with one tab and one attempt.
