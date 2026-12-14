# DEBT-546: Nothing Checks an Exact Override Against Its Consumers' Ranges

**Status:** Open
**Priority:** P4
**Date:** 2026-12-14

---

## Summary

`pnpm-workspace.yaml` pins some packages to exact versions under `overrides`. pnpm installs the pinned version whatever range a consumer declares, and nothing in the repository compares the two. When an update raises a consumer's range above the pin, the consumer installs with a version it does not declare, and nothing says so.

## Evidence

- On 2026-12-14 Dependabot's #1844 moved `next` to 16.5.1, which declares `sharp` `^0.35.6` as an optional dependency; 16.4.6 declared `^0.35.5`. The override pinned `sharp` to 0.35.5, and #1844's lockfile resolved `next@16.5.1` with `sharp@0.35.5`.
- That run's install, typecheck and lint steps passed, and its log does not name `sharp`. It failed later, at a unit test that read the day's date, which #1848 fixed.
- #1850 found the mismatch by reading `next`'s range, and raised the pin to 0.35.6 with the `next` update.
- The lockfile drift check does not see it: its header says a change to `overrides` goes unseen there (`scripts/dependencies/lockfile-drift.ts`). The lockfile holds the version a consumer resolved, not the range it declares, except for peers.
- Several pins' comments quote a consumer's range as it was read on the day the comment was written. Nothing reads them again.

## Impact

- A consumer can run on a version older than the one it declares, with no signal. For a security pin that is also a cap: it holds a package below a later fix until someone raises it.
- Nothing broke: #1844 did not merge, and #1850's reader caught the one known case.

## Options

1. **A check that fails when an exact override is outside a range one of its consumers declares.** It reads each consumer's declared range from the installed package, since the lockfile does not hold it.
2. **A step in the dependency guide only:** read each override's consumers on every update. It is what caught #1844, and it has no guard.
3. **Replace the exact pins with ranges,** as `esbuild`'s override is. The pin then stops capping, and stops naming one reviewed version, which the workspace file's comments choose on purpose.
4. **Leave it.** Rejected: the next consumer update can repeat #1844 unread.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-14. Options 2 and 3 are not taken.

## Verification

- [ ] Red first: the check fails for a consumer that declares `^0.35.6` under a pin of `0.35.5`, and passes when the pin is `0.35.6`.
- [ ] It passes on the repository's overrides as they then stand.
- [ ] CI runs it on Dependabot pull requests too, where a consumer's range moves and no secret is available.

## Related

Found while reading #1844 for #1850.
