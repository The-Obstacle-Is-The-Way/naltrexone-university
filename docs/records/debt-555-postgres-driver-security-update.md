# DEBT-555: The Postgres Driver Needs a v3 Security Update

**Status:** Open — move `postgres` to 3.4.12 and promote it before 2027-01-07; due 2027-01-02
**Priority:** P3
**Date:** 2026-12-28

---

## Summary

The lockfile held `postgres` 3.4.10 until 2027-01-02. 3.4.11 fixes a security problem in it, and 3.4.12 includes that fix. No shipped code uses the affected feature, so this is prompt upkeep, not an incident. Dependabot does not propose either release: it offers only the newest major, v4 (DEBT-554).

## Evidence

- **The fix.** On [porsager/postgres#1392](https://github.com/porsager/postgres/issues/1392) the maintainer says that 4.3.0, and 3.4.11 for v3, fix a security problem, and that an advisory follows on 2027-01-07. Until then this public record gives no more detail.
- **Not affected.** Every shipped client is only handed to Drizzle, apart from the ledger check's one fixed query (`scripts/database/migration-ledger.ts`), and neither uses the affected feature.
- **3.4.11** was published on 2026-12-08 and has been past the release-age gate (`minimumReleaseAge`) since 2026-12-15. The fix is its only change.
- **3.4.12** was published at 2026-12-26T11:52Z and clears the gate at 2027-01-02T11:52Z. It also changes login, message parsing and JSON key transforms, an option we do not set. The pool code is the same in 3.4.10 and 3.4.12, so it does not disturb BUG-391's CI count.

## Impact

No known exposure. Once the advisory is public, scanners will probably flag 3.4.10.

## Options

1. **3.4.12 once it clears the gate.** One gated release, still before the advisory. *Recommended.*
2. **3.4.11 at once, then 3.4.12.** The fix lands some days sooner, for a second gated release.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-28. It changes no price, text or policy.

1. Once the gate clears at 2027-01-02T11:52Z, make a lockfile-only update to 3.4.12 by the [dependency guide](../guides/dependencies/updating-dependencies.md). If something else still stops 3.4.12 then, take 3.4.11 that day, which needs no wait.
2. That pull request sets this status to `Verifying — production runs the update before 2027-01-07; due 2027-01-04`. The weekly job runs on Mondays, so that is its last run before the advisory. It reads `main`, so until a promotion carries this record, only the index on `dev` shows the date.
   Changed 2027-01-02: that pull request ticks the first check only. Approved pull requests that wait for this release change lines beside this record's index row, and their approvals would lapse if it changed first. The status follows with the weekly review due 2027-01-04.
3. Promote it before 2027-01-07. If that slips, record why and set `Verifying — production runs the update, and the advisory's range excludes it; due 2027-01-08`.
4. Once production runs it in time, the status becomes `Verifying — the advisory's range excludes the locked version; due 2027-01-08`.

## Verification

- [x] `pnpm-lock.yaml` holds `postgres` 3.4.11 or a later 3.x, and the full gate passed. (3.4.12, 2027-01-02.)
- [ ] It is on production. The target is before 2027-01-07; if it is later, the reason is recorded here.
- [ ] The published advisory's affected range is read, and the locked version is outside it. If it is not published by 2027-01-08, set the next date in the status. If the locked version is inside it, set the status back to Open with a date for the first fixed 3.x, then repeat these checks.

## Related

- DEBT-554: v4, which waits for two upstream fixes.
