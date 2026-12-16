# DEBT-547: Next.js 16.5.2's Age-Gate Exceptions Are Temporary

**Status:** Open — remove them; due 2026-12-23
**Priority:** P3
**Date:** 2026-12-16

---

## Summary

`pnpm-workspace.yaml` exempts ten exact versions from the 7-day release-age gate so that `next` 16.5.2 could be installed the day after it was published. The exemption is temporary, and the supply-chain playbook requires its removal once the versions are older than 7 days.

## Evidence

- Next.js published eight advisories on 2026-12-15, five high and three medium, all fixed in 16.5.2. The advisory watcher opened #1859 to #1866 for them.
- The owner approved the exception on 2026-12-16.
- Without the exceptions, `pnpm install --lockfile-only` refused exactly ten packages: `next`, `@next/env` and the eight `@next/swc-*` packages, all at 16.5.2. The last of them, `next`, was published at 2026-12-15T18:55:01.941Z, so all ten are older than 7 days from 2026-12-22T18:55:02Z.

## Impact

While the entries stay, those ten versions skip the release-age check. Each names one exact version, so no later release is exempt.

## Options

1. **Remove the whole `minimumReleaseAgeExclude` block and its comment after 2026-12-22T18:55:02Z.**
2. **Leave it.** Rejected: the playbook forbids a standing exception.

## Resolution (decided)

Option 1, as the playbook requires.

## Verification

- [ ] After 2026-12-22T18:55:02Z, with the block removed, `pnpm install --lockfile-only --config.optimistic-repeat-install=false` passes the release-age check and leaves `pnpm-lock.yaml` unchanged.

## Related

DEBT-509, which set the rule for urgent fixes and held the last such exception.
