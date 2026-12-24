# DEBT-548: Nothing Checks That the Live Site Answers

**Status:** Resolved — Sentry checks the live site, and the daily watcher checks Sentry's settings
**Priority:** P2
**Date:** 2026-12-22

---

## Summary

Vercel paused production for four days, and no check said the site was down. The release watch reads GitHub's records, not the site. The alarms that did fire named another fault: the renewal job had stopped checking in.

## Evidence

- **The outage.** Vercel paused the Hobby team at 2026-12-17T19:17:44Z for passing its CPU allowance (DEBT-512). It lifted when the owner moved the team to Pro at about 2026-12-22T01:53Z. A session noticed only on 2026-12-21, when it loaded the home page and got a 402.
- **The release watch stayed green.** "Production release watch" reads `main`'s head, its CI runs and GitHub's `Production` deployment statuses (`scripts/watchers/production-release-watch.ts`). The last deployment had succeeded, so every scheduled run through the outage passed.
- **What did fire.** The renewal job runs on production, so Sentry's cron monitor recorded a missed check-in each day from 2026-12-18T10:30Z, 15 hours in, and the alert watcher updated #1610. A Sentry workflow is set to email the owner on a missed check-in; whether those emails arrived was not checked. Both alarms say that the renewal job stopped. Neither says that no page loads, and nobody acted on either for three days.
- **Vercel's warnings.** Vercel emailed on 2026-12-11 and 2026-12-16 that the allowance was running out. Neither led to action before the pause.

## Impact

Visitors, sign-ins, Checkout and webhooks can all fail while every alarm names something else, or nothing. The causes include a hosting pause, a DNS or certificate fault, a firewall mistake and a bad release that builds. Once there are paying customers, the first report would be theirs. The Pro plan removes this cause, since usage past the credit is billed and pauses nothing unless a budget is set to; it does not remove the others.

## Options

1. **Use Sentry's uptime monitor.** The Developer plan includes one, and none is configured (read 2026-12-22). It requests one address from several regions, at intervals from one minute to one hour, opens an issue after three failures in a row, and emails once an alert is set for it. It needs no new vendor and no GitHub schedule. Turning it on is a change to the owner's Sentry settings. Two choices matter:
   - **Which address.** The home page. It shows a hosting pause and a DNS, certificate, firewall or proxy fault. Vercel can answer it from its cache, so it does not show a broken database, sign-in, Checkout or webhook, or Neon suspending the database (DEBT-534). `/api/health` also reads the database, so checking it adds database load. Move the check there after Neon Launch.
   - **Keep it out of the error quota.** A check that meets a server error can also record one. The user agent contains `SentryUptimeBot`.
2. **Load the site in the release watch.** One signed-out request to the home page in the hourly job, with the same alert issue. It is small and tested in the repository, but GitHub starts the hourly job only a few times a day (DEBT-543), so an outage could go hours unseen, and nothing covers GitHub itself failing.
3. **A separate uptime service.** Rejected: another vendor for what option 1 includes.
4. **Leave it.** Rejected: this outage lasted four days.

## Resolution

**Decided by the owner on 2026-12-23:** option 1, and it was set up that day. Sentry requests the home page every five minutes and emails the owner after three failures in a row. It uses the plan's one included monitor, and pay-as-you-go is off. `docs/architecture/observability.md` ("Operational alerts", Uptime) describes it.

The daily alert watcher now reads the monitor and its email workflow, and reports either one missing, disabled or changed. Its finding on a missed renewal check-in says to load the site first.

A check that meets a server error can also record one: at most 288 a day, so an outage would need over two weeks to use up the plan's 5,000 a month.

**After Neon Launch (DEBT-534).** The owner records the move on the [pre-sale checklist](../business/README.md#before-the-first-live-sale). That triggers DEBT-548 in [Waiting](./README.md#waiting). Retain the row if this record closes first. When Launch is confirmed, open a separate record for the work below.

- With authorization, engineering verifies production `GET /api/health` returns 200 with `ok` and `db` true. The [handler](../../app/api/health/handler.ts) runs `SELECT 1`. Neither the home page nor a clean watcher run proves that result. Record the date and outcome in that new record. Keep a failed or unavailable check open.
- Update the plan and branch limits in [Environments](../architecture/environments.md#per-preview-database-branches) and the restore windows and single-snapshot limit in [Database recovery](../guides/operations/database-recovery.md). Revisit DEBT-445 before relying on a Preview with schema changes.
- Once the health check passes, coordinate the monitor URL change with the watcher change and its tests. Check the scheduled watcher against the new settings. Update the [uptime instructions](../architecture/observability.md).

## Verification

- [x] The monitor and its email alert are on, and `docs/architecture/observability.md` records both.
- [x] A failure opens an issue, and Sentry's email about it reaches the owner (2026-12-23). Pointed at a missing page, the monitor opened an issue, and the email arrived three seconds after the workflow fired. The default high-priority workflow had fired in the same second, and the email named that one. The issue resolved after one success.
- [x] The new workflow's own email reaches the owner (2026-12-23). A second test reopened the issue after three failures, and only the new workflow fired, at 17:50:05Z. Its email reached the owner's inbox at 17:53:45Z, and the link in it carries that workflow's ID.
- [x] The watcher's missed check-in finding says to load the site, test first.
- [x] The watcher reports the monitor or its workflow missing, disabled or changed, test first. Run against the live account, it found nothing at the recorded settings, and it named the test's changed interval.
- [x] After promotion, a scheduled watcher run from `main` reads both without a finding (2026-12-24). The 17:54:04Z run, on the code from #1895, logged "none". The watcher reports a read that fails, so "none" means that it read both settings and they matched.

Corrected 2026-12-23: Sentry gives a missed, failed or timed-out renewal run the same status, `error`, so the watcher's advice covers all three. The separate post-Launch health check and monitor change are in Waiting.

## Related

DEBT-512 (the hosting plan), DEBT-523 (the release watch), DEBT-543 (GitHub's schedule), DEBT-505 (the operational alerts), DEBT-534 (Neon's plan).
