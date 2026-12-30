# DEBT-554: The Postgres Driver's v4 Waits for Two Upstream Fixes

**Status:** Open — check for a v4 release with both fixes; push it only after BUG-391’s CI count; due 2027-01-12
**Priority:** P3
**Date:** 2026-12-28

---

## Summary

The app talks to Postgres through the `postgres` package (postgres.js), on v3. Dependabot has proposed v4 four times (#1660, #1708, #1778, #1878). The pooler and Drizzle reasons for refusing #1708 and #1778 no longer hold. Two defects in every v4 release so far, 4.4.0 included, do. Both are fixed upstream but not released.

DEBT-555 holds the v3 security update, which does not wait for this.

## Evidence

**What held v4 back before.**

- **The pooler hang** ([#1332](https://github.com/porsager/postgres/issues/1332)) was a defect in Supavisor, which we do not use. On 4.3.0, bursts of 300 mixed queries, transactions and failing queries went through our PgBouncer 1.26.2: 3,000 jobs with default settings, and 3,000 more with `max_pipeline: 1`, upstream's workaround. None hung and none got a wrong answer.
- **Drizzle's open issue** ([drizzle-orm#6686](https://github.com/drizzle-team/drizzle-orm/issues/6686)) is a type error for clients from `sql.reserve()`, which we never call.

**What holds it back now.** I ran 4.3.0 against `dev` at `8aa6cae12` on 2026-12-28, in a separate copy with its own database.

- **A prepared query stopped while it waits for a lock is run again** ([#1441](https://github.com/porsager/postgres/pull/1441)), so that wait doubles. It needs a statement the server already holds. Through PgBouncer that can be a new client's first query, since the pooler shares prepared statements between clients. There, with a 2-second lock limit, a prepared query failed after 4.0 seconds on 4.3.0 and 2.0 on 3.4.10. Drizzle's queries are not prepared and failed after 2.0 on both. The ledger check is the only shipped prepared query. Its test, "fails the managed ledger precheck at its five-second lock bound", failed in both runs on 4.3.0 and passed on 3.4.10. With upstream's one-line fix applied by hand it passed.
- **After an outage, queries keep failing with the old error** until the next connection attempt, up to 20 seconds later ([#1409](https://github.com/porsager/postgres/issues/1409), fixed by [#1414](https://github.com/porsager/postgres/pull/1414)). This would reach the app's own pool. It is upstream's report; I did not reproduce it.
- **Every v4 before 4.4.0:** after one refused connection the pool does not grow again while any connection stays open ([#1395](https://github.com/porsager/postgres/issues/1395)).

**The rest of the trial on 4.3.0.** All 9,436 unit tests passed. Integration had 1,034 passes and three failures: the ledger test, and two tests of idle transactions that expect `CONNECTION_CLOSED`, where v4 reports the server's `25P03`, or `08P01` through PgBouncer. No shipped code branches on those codes, but error diagnostics would start to log them. Typecheck failed only on the `socket` option in `db-connection-session.integration.test.ts` and `db-pooler-timeouts.integration.test.ts`, which 4.4.0's notes say is fixed.

**Not tested:** 4.4.0 (it was two days old), the build, E2E and Neon's own pooler.

## Impact

Nothing is broken on v3. On v4 today, a deploy blocked at the ledger check could wait about ten seconds instead of five, when the pooler already holds the statement. A short database outage could last longer for learners.

## Options

1. **Wait for a release with both fixes.** *Recommended.*
2. **4.4.0 as soon as it clears the 7-day release-age gate,** with the ledger query made unprepared. It leaves the outage defect in the app's pool.
3. **Stay on v3.** It still gets fixes, and nothing here needs v4. This is the fallback if v4 keeps regressing. It needs a Dependabot `ignore` for `postgres` majors, or v3 releases stay hidden behind v4.
4. **Move to `pg`, another Postgres driver.** Not worth it for speed alone. Compare it if this package must be left anyway.
   - *Gain:* `postgres` sends a query's text, waits, then sends its values. `pg` sends both at once, so a tutor question would need about 48 trips to the database instead of 90. But the server's processor does most of the work in a practice request, so a learner would hardly notice.
   - *Cost in the app:* the shared database type, five reads of raw `db.execute` results, which `pg` returns as an object with `rows`, and 16 test files that force errors through this package's own query class.
   - *Cost in the scripts:* seven import `postgres` themselves, so it would stay installed until they move too.
   - *Traps:* `pg` reads a timeout of `'30s'` as 30 milliseconds and does not send our `TimeZone` setting. A connection lost during a transaction raises an `error` event that stops the server unless the app listens for it.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-28. It changes no price, text or policy.

Take the first release that is seven days old and whose notes list #1409 (the outage fix, merged as #1414) and #1441. If there is none on 2027-01-12, record that here, then set the next date or choose option 3 with its reason. Close any Dependabot proposal without both fixes with this record's ID, as #1878 (4.3.0) was on 2026-12-28. Do not push v4 before BUG-391's 100 CI runs are recorded, since they include pull requests and a new pool would change what they measure. If that count is unfinished on 2027-01-12, set the next date. The upgrade gets its own pull request, which:

- updates the two idle-transaction expectations;
- adds a test of concurrent queries through PgBouncer to the integration lane;
- checks whether v4 reads bracketed IPv6 hosts, as its notes say. If it does, `tests/shared/integration-database-host.ts` and the note in `docs/guides/testing/integration-tests.md` lose their reason;
- checks queries that bind a `Date`, boolean, `bigint` or array where the SQL does not fix the type, because v4 lets the server decide it;
- passes the full gate, E2E and the gated QA procedures, then a watch of production errors and connections after release.

Corrected 2026-12-28, after the challenge: the doubled wait needs an already prepared statement; the pool defect covers every v4 before 4.4.0; the job count separates the workaround; and the outage fix is named as upstream's notes name it. After review, the v3 security update moved to DEBT-555, so that each has its own date, and the production check applies only if v4 ships.

Corrected 2026-12-29: added option 4, from BUG-398's measurements. The decision is unchanged.

## Verification

- [ ] v4 is on `main` from a release with #1409 and #1441, with the ledger test passing unchanged, or option 3 is recorded with its reason.
- [ ] If v4 ships, a day of production after its release shows no new database errors. If option 3 is recorded instead, this does not apply.

## Related

- DEBT-555: the v3 security update.
- BUG-391: its CI count must finish first.
- BUG-345 (closed): the lock limit whose wait v4 can double for a prepared query.
- BUG-358 (closed): the IPv6 refusal that v4 may retire.
