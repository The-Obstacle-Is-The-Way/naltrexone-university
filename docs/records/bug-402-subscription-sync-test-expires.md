# BUG-402: The Subscription Sync Test Expires on June 1, 2027

**Status:** Open — give the fake a fixed clock before the fixture expires; due 2027-05-31
**Priority:** P3
**Date:** 2026-12-30

---

## Summary

The test "keeps a row the write guard prefers" expects an active subscription to keep winning after its paid period ends.

## Evidence

In `src/application/shared/sync-customer-subscription.test.ts:122-146` the stored period ends at midnight UTC on June 1, 2027. `src/application/test-helpers/fakes/fake-subscription-repository.ts:59,128` reads the real clock. The guard requires a period end strictly after now (`src/domain/services/subscription-write-guard.ts:19,35`).

Run that test with only `Date` faked. It passed at `2027-05-31T23:59:59.999Z`. At `2027-06-01T00:00:00.000Z` it expected the active row and received the unpaid row ending November 1, 2026.

## Impact

The unit gate will fail on unchanged code.

## Options

Moving the end date postpones the failure. The fake already accepts a clock.

## Resolution (decided)

Pass the fake a fixed time inside the stored period. Keep the production guard and the existing assertions.

## Verification

- [ ] Reproduce the failure at the boundary, then pass the same test with the outside clock before, at and after it.
- [ ] Link the subscription test fix PR, separate from the DEBT-557 audit. Record the unit gate.

## Related

The test uses the subscription write guard through the repository fake.
