# BUG-406: A Feedback Report With No Details Is Refused

**Status:** Verifying — send a report with no details on the dev preview, then verify promotion; due 2027-01-12
**Priority:** P2
**Date:** 2026-12-31

---

## Summary

**Give feedback** marks its details as optional. Leaving them empty made every report fail, on every page that has the form, with "Couldn't send your feedback. Check your connection."

## Evidence

Found while testing the fix for BUG-403, by sending a report through the real controller instead of a stub.

1. With no details, the form sends `comment: null` (`components/question/question-report-dialog.tsx`). The input check in `src/adapters/controllers/question-feedback-controller.ts` accepted text or a missing value, not `null`. It replied `VALIDATION_ERROR`, "Invalid input: expected string, received null".
2. Both sides are as old as the feature: written on 2026-06-02 and on `main` since 2026-06-14 (#435).
3. The use case, the entity and the database all accept a report with no comment.

**Is it the only one?** The pages can call 25 server actions through `client-actions.ts`. A scratch copy also passed every one of their calls in 36 browser test files through the real controllers' input checks: 1,967 calls, covering all 25. The checks refused 13. Nine were this fault, which the stubs had hidden. The other four used a made-up question ID that exists only in a test.

**Why nobody noticed.** The same reasons as BUG-403: refused input reaches neither the server log nor Sentry, and the page tests used stubs.

## Impact

A learner who picked a reason and added no details could not send the report, and the message blamed their connection. Adding any text worked. Answers and scores were not affected.

## Options

1. Accept `null` as "no details", which is what the page, the use case and the database already mean by it.
2. Make the form leave the field out. A page opened before the release would keep failing until it is reloaded.

## Resolution (decided)

Option 1.

## Verification

- [x] A controller test for blank, `null` and missing details, and a page test that sends a report with none. The `null` cases failed first.
- [x] `tests/e2e/question-feedback.spec.ts` sends a report with no details to the real server.
- [ ] Send a report with no details on the dev preview, then verify promotion.

## Related

BUG-403, found in the same reports.
