# BUG-397: CI's PgBouncer Image Lacks 1.26.2's Security Fixes

**Status:** Verifying — after promotion, `main`'s CI pulls the new digest and the pooler suite passes; due 2026-12-30
**Priority:** P3
**Date:** 2026-12-23

---

## Summary

CI and local integration tests ran PgBouncer 1.26.1, from `edoburu/pgbouncer` `v1.26.1-p0`. PgBouncer 1.26.2, released on 2026-12-15, fixes ten CVEs. The dependency guide refreshes the image on a security release, and an image that carries this one exists, so both pins move to it. The weekly queue review of 2026-12-23 found it.

## Evidence

- **The release.** [PgBouncer 1.26.2](https://github.com/pgbouncer/pgbouncer/releases/tag/pgbouncer_1_26_2) lists CVE-2026-145678 to CVE-2026-145687.
- **The pins.** Before the fix, `PGBOUNCER_IMAGE_DIGEST` in `.github/workflows/ci.yml:93` and the literal digest in `docker-compose.yml:26` both named `v1.26.1-p0`.
- **The new image.** Docker Hub's `v1.26.2-p0`, pushed 2026-12-17T14:37:19Z, has index digest `sha256:001ba8507c02529935f25116d7ca678b95a1112c7b1d8b682f6d986b8c76f28c`. Run without network access, its executable reports PgBouncer 1.26.2.
- **Both registries serve it.** On 2026-12-23 the raw index bodies from `docker.io` and `mirror.gcr.io` both hashed to that digest, so BUG-352's 14-day wait does not apply.
- **What reaches this setup.** `docker-compose.yml` sets `scram-sha-256`, transaction pooling and prepared statements, and no HBA file. By the release notes' own conditions, three of the ten need an authentication method it does not use (CVE-2026-145679, -145682 and -145686). The configuration does not rule out the other seven.

## Impact

The pooler is a test service, not a production one: its host port binds to `127.0.0.1`, other containers on its Docker network can also reach it, and it holds only test data behind a well-known password. Exposure is small. Production connects through Neon's own pooler, which this image does not affect.

## Options

1. **Move both pins to `v1.26.2-p0`,** by the dependency guide's PgBouncer section.
2. **Wait for a later tag.** Nothing argues for it.

## Resolution (decided)

Option 1. `PGBOUNCER_IMAGE_DIGEST` and the digest in `docker-compose.yml` change together, each with its version comment. BUG-367's Waiting row holds the watch for the next release. Its closing change left that row out, so this record's pull request adds it.

## Verification

- [x] Both pins name `v1.26.2-p0`'s digest, and `tests/ci-service-images.test.ts` passes. It failed with only one pin moved.
- [ ] BUG-345's pooler suite passes unchanged, locally and in the pull request's CI. Locally it did on 2026-12-23, on a container that reports 1.26.2 and logs the same three kinds of warning as 1.26.1.
- [ ] After promotion, `main`'s CI pulls the new digest and the pooler suite passes.

## Related

- BUG-367: the previous refresh, to `v1.26.1-p0`.
- BUG-352: the two registries, and the trigger for an owner-controlled copy.
- BUG-345: the pooler suite that accepts a refresh.
