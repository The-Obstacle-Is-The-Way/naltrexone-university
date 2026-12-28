# DEBT-554: The Postgres Driver Needs a Security Update Now and v4 Later

**Status:** Open — move `postgres` to 3.4.12 once it clears the 7-day gate; due 2027-01-02. Then check for a v4 release on 2027-01-12
**Priority:** P3
**Date:** 2026-12-28

---

## Summary

The app talks to Postgres through the `postgres` package (postgres.js), locked at 3.4.10. Two updates are due, for different reasons:

1. **3.4.12, now.** 3.4.11 carries a security fix. No shipped code uses the affected feature, so this is prompt upkeep, not an incident.
2. **v4, later.** Dependabot has proposed it four times (#1660, #1708, #1778, #1878). The reasons for the first refusals no longer hold. Two defects in every v4 release so far, 4.4.0 included, do. Both are fixed upstream but not released.

## Evidence

**The security fix.** On [porsager/postgres#1392](https://github.com/porsager/postgres/issues/1392) the maintainer says that 4.3.0, and 3.4.11 for v3, fix a security problem, and that an advisory follows on 2027-01-07. Until then this public record gives no more detail. Every shipped client is only handed to Drizzle, apart from the ledger check's one fixed query (`scripts/database/migration-ledger.ts`), and neither uses the affected feature. 3.4.12 was published at 2026-12-26T11:52Z, so it clears the release-age gate (`minimumReleaseAge`) at 2027-01-02T11:52Z. Dependabot does not propose it: it offers only the newest major.

**What held v4 back before.**

- **The pooler hang** ([#1332](https://github.com/porsager/postgres/issues/1332)) was a defect in Supavisor, which we do not use. On 4.3.0, bursts of 300 mixed queries, transactions and failing queries through our PgBouncer 1.26.2, 6,000 jobs in all, had no hang and no wrong answer.
- **Drizzle's open issue** ([drizzle-orm#6686](https://github.com/drizzle-team/drizzle-orm/issues/6686)) is a type error for clients from `sql.reserve()`, which we never call.

**What holds it back now.** I ran 4.3.0 against `dev` at `8aa6cae12` on 2026-12-28, in a separate copy with its own database.

- **A timed-out prepared query is run again** ([#1441](https://github.com/porsager/postgres/pull/1441)), so `lock_timeout` and `statement_timeout` take twice as long. Through PgBouncer, with a 2-second lock limit, a prepared query failed after 4.0 seconds on 4.3.0 and 2.0 on 3.4.10. Drizzle's queries are not prepared and failed after 2.0 on both. The ledger check is the only shipped prepared query. Its test, "fails the managed ledger precheck at its five-second lock bound", failed in both runs on 4.3.0 and passed on 3.4.10. With upstream's one-line fix applied by hand it passed.
- **After an outage, queries keep failing with the old error** until the next connection attempt, up to 20 seconds later ([#1409](https://github.com/porsager/postgres/issues/1409), fixed by [#1414](https://github.com/porsager/postgres/pull/1414)). This would reach the app's own pool. It is upstream's report; I did not reproduce it.
- **4.3.0 only:** after one refused connection the pool does not grow again while any connection stays open ([#1395](https://github.com/porsager/postgres/issues/1395)). 4.4.0 fixes it.

**The rest of the trial on 4.3.0.** All 9,436 unit tests passed. Integration had 1,034 passes and three failures: the ledger test, and two tests of idle transactions that expect `CONNECTION_CLOSED`, where v4 reports the server's `25P03`, or `08P01` through PgBouncer. No shipped code reads those codes. Typecheck failed only on the `socket` option in `db-connection-session.integration.test.ts` and `db-pooler-timeouts.integration.test.ts`, which 4.4.0's notes say is fixed.

**Not tested:** 4.4.0 (it was two days old), the build, E2E and Neon's own pooler.

## Impact

- **On 3.4.10:** no known exposure. Once the advisory is public, scanners will flag the locked version.
- **On v4 today:** a deploy blocked at the ledger check would wait ten seconds instead of five, and a short database outage could last longer for learners.

## Options

1. **3.4.12 now, then v4 once a release has both fixes.** *Recommended.*
2. **4.4.0 as soon as it clears the gate,** with the ledger query made unprepared. It leaves the outage defect in the app's pool.
3. **Stay on v3.** It still gets fixes, and nothing here needs v4. This is the fallback if v4 keeps regressing.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-28. It changes no price, text or policy.

**Step 1: 3.4.12, from 2027-01-02 and before 2027-01-07.** A lockfile-only update by the [dependency guide](../guides/dependencies/updating-dependencies.md), released to production before the advisory. The app's pool behaves the same in 3.4.10 and 3.4.12: the difference is in login, message parsing and the affected feature.

**Step 2: v4, checked on 2027-01-12.** Take the first release that lists #1414 and #1441 and is seven days old. If there is none, record that here and set the next date. Close any Dependabot proposal for 4.4.0 or older with this record's ID. Do not merge v4 before BUG-391's 100 CI runs are recorded, since a new pool would change what they measure. The upgrade gets its own pull request, which:

- updates the two idle-transaction expectations;
- adds a test of concurrent queries through PgBouncer to the integration lane;
- checks whether v4 reads bracketed IPv6 hosts, as its notes say. If it does, `tests/shared/integration-database-host.ts` and the note in `docs/guides/testing/integration-tests.md` lose their reason;
- checks queries that bind a `Date`, boolean, `bigint` or array where the SQL does not fix the type, because v4 lets the server decide it;
- passes the full gate, E2E and the gated QA procedures, then a watch of production errors and connections after release.

## Verification

- [ ] `pnpm-lock.yaml` holds `postgres` 3.4.12 or a later 3.x, the full gate passed, and it is on `main` before 2027-01-07.
- [ ] The advisory's affected range is read once it is public, and the locked version is outside it.
- [ ] v4 is on `main` from a release with #1414 and #1441, with the ledger test passing unchanged, or option 3 is recorded with its reason.
- [ ] After the v4 release, a day of production shows no new database errors.

## Related

- BUG-391: its CI count must finish first.
- BUG-345 (closed): the lock and statement limits that v4 doubles for prepared queries.
- BUG-358 (closed): the IPv6 refusal that v4 may retire.
