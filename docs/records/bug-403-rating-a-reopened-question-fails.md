# BUG-403: Ratings and Reports Fail on a Reopened Question

**Status:** Open — send no attempt ID for an answer reopened from its session
**Priority:** P2
**Date:** 2027-01-01

---

## Summary

In an unfinished tutor session, going back to an answered question and rating it always fails with "Couldn't save rating". **Give feedback** there has the same fault.

## Evidence

Found during the release check of 2027-01-01 on the dev preview. Production runs the same code.

1. Start a tutor session, answer a question, press **Next**, then **Previous**, and press a rating. It failed three times out of three, and the button went back to its old state. Rating straight after answering works.
2. The request carried `"attemptId":"restored"`. The server replied `VALIDATION_ERROR`, "Invalid GUID".
3. `app/(app)/app/practice/shared/use-question-flow-core.ts:20,205-213` builds the result for a reopened answer. The result's type requires an attempt ID and the server sends none (`PreviousSubmission` in `src/application/use-cases/get-next-question.ts:46`), so the code fills in the word `restored`. The page passes it on with ratings and reports (`[sessionId]/hooks/use-practice-session-page-model.ts:223-227`). Their input check accepts an ID or nothing (`src/adapters/controllers/question-feedback-controller.ts`).

The placeholder dates from 2026-02-16, when nothing read it. Ratings started to on 2026-06-02. It is the only made-up ID in the app's code.

**Why nobody noticed.** Refused input counts as an expected outcome, so it reaches neither the logs nor Sentry (`src/application/errors/error-diagnostic-policy.ts:3-8`). The page tests replace the server with stubs that accept any ID, and no E2E test rates a question.

## Impact

The learner's rating or report is lost. Their answer and session are safe. They can rate the question right after answering it, or open it from the session summary or History.

## Options

1. Send no attempt ID. The session and question already identify the attempt, because a session stores one attempt per question (`db/schema.ts`, `ATTEMPTS_SESSION_QUESTION_UQ`). The server accepts this, and the exam review does it today.
2. Return the real attempt ID with a reopened answer. That adds a read to every reopened question, which BUG-398 is cutting.
3. Hide ratings on a reopened question. That removes a working feature to hide a fault.

## Resolution (decided)

Option 1. Give the answer on screen its own type, whose attempt ID can be missing, and delete the placeholder. The compiler then stops anyone from treating a stand-in as an ID.

## Verification

- [ ] A page test that fails first: reopen an answered tutor question, rate it and report it.
- [ ] An E2E test against the real server: rate a reopened question, reload, and see the rating.
- [ ] After promotion, rate a reopened question on the production build.

## Related

BUG-260 set the rules for the IDs a rating may carry. BUG-398 limits reads on these screens.
