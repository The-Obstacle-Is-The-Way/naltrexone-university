# BUG-402: The Subscription Sync Test Expires on June 1, 2027

**Status:** Resolved — the test gives the fake a fixed clock
**Priority:** P3
**Date:** 2026-12-30

---

## Summary

The test "keeps a row the write guard prefers" expects an active subscription to keep winning after its paid period ends.

## Evidence

In `src/application/shared/sync-customer-subscription.test.ts:122-146` the stored period ends at midnight UTC on June 1, 2027. `src/application/test-helpers/fakes/fake-subscription-repository.ts:59,128` reads the real clock. The guard requires a period end strictly after now (`src/domain/services/subscription-write-guard.ts:19,35`).

Run that test with only `Date` faked. It passed at `2027-05-31T23:59:59.999Z`. At `2027-06-01T00:00:00.000Z` it expected the active row and received the unpaid row ending November 1, 2026.

## Impact

The unit gate would have failed on unchanged code, blocking every push and merge.

## Options

Moving the end date postpones the failure. The fake already accepts a clock.

## Resolution (decided)

Pass the fake a fixed time inside the stored period. Keep the production guard and the existing assertions.

## Verification

- [x] Before the fix, the test passed at `2027-05-31T23:59:59.999Z` and failed at `2027-06-01T00:00:00.000Z`. With the fix it passes there and with the outside clock in 2026 and 2031.
- [x] With the clock 400 days ahead, no other unit, browser or database test expires. Ten database tests failed only because Postgres kept the real time. `tests/security-txt.test.ts` fails there on purpose: that file expires on 2027-06-13, and a scheduled watcher warns first.

## Related

The test uses the subscription write guard through the repository fake.
