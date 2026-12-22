# DEBT-548: Nothing Checks That the Live Site Answers

**Status:** Open — the owner decides on option 1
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
   - **Which address.** The home page. It shows a hosting pause and a DNS, certificate, firewall or proxy fault. Vercel can answer it from its cache, so it does not show a broken database, sign-in, Checkout or webhook, or Neon suspending the database (DEBT-534). `/api/health` also reads the database, but each request can wake it, and Neon's Free plan counts that compute. Move the check there after Neon Launch.
   - **Keep it out of the error quota.** A check that meets a server error can also record one. The user agent contains `SentryUptimeBot`.
2. **Load the site in the release watch.** One signed-out request to the home page in the hourly job, with the same alert issue. It is small and tested in the repository, but GitHub starts the hourly job only a few times a day (DEBT-543), so an outage could go hours unseen, and nothing covers GitHub itself failing.
3. **A separate uptime service.** Rejected: another vendor for what option 1 includes.
4. **Leave it.** Rejected: this outage lasted four days.

## Resolution

Recommended: option 1, with the home page every five minutes. The owner decides, because it changes Sentry's settings. With it, #1610's line about a missed check-in also says to load the site first (`scripts/watchers/operational-alert-watcher.ts:104`).

## Verification

- [ ] The monitor and its email alert are on, and `docs/architecture/observability.md` records both.
- [ ] One failure is proved: the monitor points for a short time at an address that answers 404, and the email arrives.
- [ ] The watcher's missed check-in line says to load the site, test first.
- [ ] The operational alert watcher reads the monitor's state, so a disabled monitor is reported, or the owner declines that.

## Related

DEBT-512 (the hosting plan), DEBT-523 (the release watch), DEBT-543 (GitHub's schedule), DEBT-505 (the operational alerts), DEBT-534 (Neon's plan).
