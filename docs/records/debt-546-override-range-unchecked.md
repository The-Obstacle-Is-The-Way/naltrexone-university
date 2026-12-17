# DEBT-546: Nothing Checks an Exact Override Against Its Consumers' Ranges

**Status:** Open
**Priority:** P3
**Date:** 2026-12-14

---

## Summary

`pnpm-workspace.yaml` pins some packages to exact versions under `overrides`, and nothing in the repository compares a pin with the range its consumer declares. When an update raises a consumer's range above the pin, the consumer installs with a version below the one it declares, and CI can pass.

## Evidence

- **`sharp`.** Dependabot's #1844 moved `next` to 16.5.1, which declares `sharp` `^0.35.6` as an optional dependency; 16.4.6 declared `^0.35.5`. The pin was 0.35.5, and #1844's lockfile resolved `next@16.5.1` with `sharp@0.35.5`. #1844's CI run passed install, typecheck and lint, and its log does not name `sharp`. It stopped at a unit test that read the day's date, which #1848 fixed. #1850 raised the pin to 0.35.6 with the `next` update.
- **`source-map-js`.** Dependabot's #1851 moves `postcss` to 8.5.34, which declares `source-map-js` `^1.2.4`; 8.5.33 declared `^1.2.2`. The pin is 1.2.2, and #1851's lockfile resolves `postcss@8.5.34` with `source-map-js@1.2.2`. Its 2026-12-14 CI run passed every step it ran, the build included, and its log does not name `source-map-js`. The 2026-12-16 update still resolves 1.2.2 and passed CI. The open bundle #1858 carries the earlier #1851 updates and raises the pin to 1.2.4. It adds no check.
- The second case was found by the challenge of this record. The read that found the first had not found it.
- For a dependency or an optional dependency, the lockfile holds the version a consumer resolved, not the range it declares.
- One pin sits above its consumer's range on purpose: `qs` 6.16.1, where `typed-rest-client` declares exactly 6.15.1. The pin's comment says why.

## Impact

- A consumer can run on a version below the one it declares, with no signal.
- No breakage is known. As of 2026-12-17, #1844 closed unmerged, #1850 merged with the higher `sharp` pin, and #1851 and #1858 remain open.
- This is P3 and not P4 because the only guard is a reader, and the reader missed one of two cases.

## Options

1. **A check that fails when an exact override is below the range one of its consumers declares.** It reads each consumer's declared range from the installed package.
2. **A step in the dependency guide only:** read each override's consumers on every update. It has no guard.
3. **Replace the exact pins with ranges,** as `esbuild`'s override is, or key each pin by the versions it replaces. A consumer above the pin then resolves freely, so the pin no longer names one reviewed version.
4. **Leave it.** Rejected: #1851 passed CI with the mismatch.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-14 after a second agent's challenge. Options 2 and 3 are not taken.

## Verification

- [ ] Red first: the check fails for a consumer that declares `^0.35.6` under a pin of `0.35.5`, and passes when the pin is `0.35.6`.
- [ ] It passes for a pin above its consumer's range, as `qs`'s is.
- [ ] It passes on the repository's overrides as they then stand.
- [ ] CI runs it on Dependabot pull requests too, where a consumer's range moves and no secret is available.

## Related

#1844, #1848, #1850, #1851 and #1858.

Corrected 2026-12-17: updated the PR states and distinguished #1851's mismatch from #1858's pin increase.
