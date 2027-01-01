# BUG-403: Ratings and Reports Fail on a Reopened Question

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P2
**Date:** 2026-12-31

---

## Summary

In an unfinished tutor session, going back to an answered question and rating it always failed with "Couldn't save rating". **Give feedback** failed there too.

Corrected 2026-12-31 after an independent challenge: quoted the server's reply exactly, cited where both logs skip it, and named the page tests, not the compiler, as the guard.

## Evidence

Found during the release check of 2026-12-31 on the dev preview. Production ran the same code.

1. Start a tutor session, answer a question, press **Next**, then **Previous**, and press a rating. It failed three times out of three, and the button went back to its old state. Rating straight after answering worked.
2. The request carried `"attemptId":"restored"`. The server replied `VALIDATION_ERROR`, "Invalid input", with "Invalid GUID" for that field.
3. `app/(app)/app/practice/shared/use-question-flow-core.ts` rebuilds the result of a reopened answer. The result's type required an attempt ID and the server sends none (`PreviousSubmission` in `src/application/use-cases/get-next-question.ts`), so the code filled in the word `restored`. The page passed it on with ratings and reports. Their input check accepts an ID or nothing.

The placeholder dates from 2026-02-16, when nothing read it. Ratings started to on 2026-06-02. It was the only made-up ID in the app's code.

**Why nobody noticed.** Refused input counts as an expected outcome. The server does not log it (`src/adapters/controllers/action-result.ts:57`), and the page does not report it to Sentry (`src/application/errors/error-diagnostic-policy.ts:3-8`). The page tests replaced the server with stubs that accept any ID, and no E2E test rated a question.

## Impact

The learner's rating or report was lost. Their answer and session were safe. They could rate the question right after answering it, or open it from the session summary or History.

## Options

1. Send no attempt ID. The session and question already identify the attempt, because a session stores one attempt per question (`ATTEMPTS_SESSION_QUESTION_UQ` in `db/schema.ts`). The server accepts this, and the exam review does it today.
2. Return the real attempt ID with a reopened answer. That adds a read to every reopened question, which BUG-398 is cutting.
3. Hide ratings on a reopened question. That removes a working feature to hide a fault.

## Resolution (decided)

Option 1. The answer on screen has its own type, `ShownAnswer`, whose attempt ID can be missing, and the placeholder is gone. A made-up string would still compile, so the page tests check the exact ID that reaches the server.

## Verification

- [x] Page tests that failed first: reopen an answered tutor question, rate it and report it, through the real controller and use cases (`use-practice-session-page-model-feedback.browser.spec.tsx`).
- [x] `tests/e2e/question-feedback.spec.ts` against the real server: rate and report a reopened question, reload, go back to it and see the rating.
- [x] On the dev preview, a rating on an earlier question of a resumed session was stored, and still there after a reload. A report from a reopened question rests on the tests. Promoted on 2027-01-01 (#1937).

## Related

BUG-406 is a second fault in the same reports. BUG-260 set the rules for the IDs a rating may carry.
