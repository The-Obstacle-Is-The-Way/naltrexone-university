# DEBT-555: The Postgres Driver Needs a v3 Security Update

**Status:** Open — move `postgres` to 3.4.12 and promote it before 2027-01-07; due 2027-01-02
**Priority:** P3
**Date:** 2026-12-28

---

## Summary

The lockfile holds `postgres` 3.4.10. 3.4.11 fixes a security problem in it, and 3.4.12 includes that fix. No shipped code uses the affected feature, so this is prompt upkeep, not an incident. Dependabot does not propose either release: it offers only the newest major, v4 (DEBT-554).

## Evidence

- **The fix.** On [porsager/postgres#1392](https://github.com/porsager/postgres/issues/1392) the maintainer says that 4.3.0, and 3.4.11 for v3, fix a security problem, and that an advisory follows on 2027-01-07. Until then this public record gives no more detail.
- **Not affected.** Every shipped client is only handed to Drizzle, apart from the ledger check's one fixed query (`scripts/database/migration-ledger.ts`), and neither uses the affected feature.
- **3.4.11** was published on 2026-12-08 and has been past the release-age gate (`minimumReleaseAge`) since 2026-12-15. The fix is its only change.
- **3.4.12** was published at 2026-12-26T11:52Z and clears the gate at 2027-01-02T11:52Z. It also changes login, message parsing and JSON key transforms, an option we do not set. The pool code is the same in 3.4.10 and 3.4.12, so it does not disturb BUG-391's CI count.

## Impact

No known exposure. Once the advisory is public, scanners will probably flag the locked version.

## Options

1. **3.4.12 once it clears the gate.** One gated release, still before the advisory. *Recommended.*
2. **3.4.11 at once, then 3.4.12.** The fix lands some days sooner, for a second gated release that changes nothing a shipped path uses.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-28. It changes no price, text or policy.

- From 2027-01-02, a lockfile-only update by the [dependency guide](../guides/dependencies/updating-dependencies.md). If anything stops 3.4.12, take 3.4.11 the same day, which needs no wait.
- That pull request sets this status to `Verifying — production runs the update, and the advisory's range excludes it; due 2027-01-08`.
- Promote it before 2027-01-07.

## Verification

- [ ] `pnpm-lock.yaml` holds `postgres` 3.4.11 or a later 3.x, and the full gate passed.
- [ ] It is on production. The target is before 2027-01-07; if it is later, the reason is recorded here.
- [ ] The published advisory's affected range is read, and the locked version is outside it. If it is not published by 2027-01-08, set the next date in the status.

## Related

- DEBT-554: v4, which waits for two upstream fixes.
