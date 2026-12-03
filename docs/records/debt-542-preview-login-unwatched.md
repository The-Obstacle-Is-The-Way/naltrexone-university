# DEBT-542: Nothing Watches the Preview's Login

**Status:** Open — the weekly signed-out `curl`, due 2026-12-06, until the daily check runs
**Priority:** P2
**Date:** 2026-12-03

---

## Summary

One Vercel setting, Vercel Authentication, keeps every preview deployment behind a login. Every preview shares one database, which holds the real question bank, so with the setting off anyone can reach the bank (`docs/architecture/environments.md`, "Previews Need a Vercel Login").

No scheduled job checks that the login is still there. If a person or an agent turns the setting off again, nothing raises an alarm. The only check is made by hand: the weekly queue review requests the `dev` alias signed out.

## Evidence

Read on 2026-12-03.

- **It has been off before, on purpose.** BUG-080 (2026-02-06) turned the setting off to let webhooks through, reasoning that previews hold no production data. It was still off when BUG-387 was found on 2026-11-28, by which time the previews' database held the real bank.
- **The login is on now.** At 20:28Z a signed-out GET of `/api/health` on the `dev` alias (`naltrexone-university-git-dev-….vercel.app`) answered 302 to `https://vercel.com/sso-api`, with `curl` and with Node's `fetch` set to `redirect: 'manual'`.
- **Nothing scheduled looks.** No file under `.github/`, `scripts/`, `app/`, `src/` or `lib/`, nor `vercel.json`, names a `*.vercel.app` address or reads the project's protection setting.
- **A private alarm path exists.** The renewal job runs daily on production (`vercel.json`) and already makes one outside check: `checkScheduledChecksRunning` (`src/adapters/jobs/scheduled-checks.ts`) reads GitHub through a gateway and raises an operational alert. An alert is a kind from a closed list and a count (`src/application/ports/operational-alerts.ts`). Sentry emails it to the owner, the watcher copies it into a GitHub issue that does not name the kind, and Sentry reports the job itself stopping (`docs/architecture/observability.md`, "Operational alerts").
- **A public issue cannot carry this alarm.** The repository is public, so an issue that a job opens when the login is gone tells anyone that the bank is open. The watcher's copies leave the alert's kind out for that reason (`copyTitle` in `scripts/watchers/operational-alert-watcher.ts`).

## Impact

The question bank is the product, and a copy cannot be taken back (BUG-387). A reopened preview would be noticed within seven days at best, and only if that week's review makes its request.

## Options

1. **A daily signed-out request from the renewal job,** which raises an operational alert unless Vercel's login answers. The alarm is private, and it needs no new secret or schedule. It is application code.
2. **The same request from a GitHub workflow,** which opens an issue assigned to the owner. It needs no application code. But the issue is public, and so is the script that opens it, so no wording hides what the issue means.
3. **Read the setting from Vercel's API.** It needs a Vercel token, and the project record it would read holds the bypass value (`AGENTS.md`).
4. **Keep only the weekly request by hand.** A reopened preview can go unseen for seven days, and longer if a review skips it.

## Resolution (decided)

Option 1, chosen by this session on 2026-12-03 after a second agent's challenge to option 2, which it had first described to the owner. That day the owner chose not to build the check yet and asked for this record, so that it is built soon. It is one pull request:

- **The check** sits beside `checkScheduledChecksRunning` in the renewal job and is built like it: a gateway makes the read, the job reports the outcome in its result, and the check never fails the job. It sends one signed-out GET to the `dev` alias's `/api/health` and does not follow the redirect. Only a 302 whose `Location` is on `https://vercel.com/` is the login. Any other answer raises a new kind in `OPERATIONAL_ALERT_KINDS`. A request that gets no answer is logged and raises nothing, as that check treats a GitHub outage.
- **The address.** The documents elide the alias's full address. The builder decides where it lives: a constant cannot be left unset, and a Production variable keeps it out of the repository.
- **The documents.** A row for the new kind in `observability.md`'s table of alerts, saying to turn the setting back on, and a sentence naming the check in "Previews Need a Vercel Login".
- **What it does not see.** Another way past the login, such as a Shareable Link or a leaked bypass value. The rules in "Previews Need a Vercel Login" cover those.

**Until the check's first production run,** each weekly queue review requests the `dev` alias's `/api/health` signed out, records the answer in its pull request and advances this status's date. `curl -sI` shows a 302 whose `location` is on `vercel.com`. Any other answer may be BUG-387 again: tell the owner at once.

## Verification

- [ ] Red first: the login raises nothing. A 200, and a redirect to any other host, each raise the alert. A request that gets no answer is logged and raises nothing. In each case the job finishes.
- [ ] The open path is read live without unlocking the preview: the gateway's read of `https://addictionboards.com/api/health`, which is public by design, is reported as not the login.
- [ ] After promotion, a production run of the job reports the login present in its result and raises no alert. That also shows a production function is answered as a stranger is; if it is not, this record returns to its options. The weekly request by hand then ends.

## Related

- BUG-387, the exposure, and BUG-080, which turned the setting off. This record takes over BUG-387's Waiting row. That row asked for a hosted run that fails on a signed-out 200. No run meets one while the preview stays locked, so the production proof here is of the login only.
- BUG-377, whose open check (due 2026-12-04) proves the two routes an operational alert takes to the owner.
