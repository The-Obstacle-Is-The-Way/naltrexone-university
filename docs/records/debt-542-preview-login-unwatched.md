# DEBT-542: Nothing Watches the Preview's Login

**Status:** Open — build the daily signed-out check; until then, the weekly `curl`; due 2026-12-06
**Priority:** P2
**Date:** 2026-12-03

---

## Summary

One Vercel setting, Vercel Authentication, keeps every preview deployment behind a login. Every preview shares one database, which holds the real question bank, so with the setting off anyone can reach the bank (`docs/architecture/environments.md`, "Previews Need a Vercel Login").

No scheduled job checks that the login is still there. If a person or an agent turns the setting off again, nothing raises an alarm. The only check is made by hand: the weekly queue review requests the `dev` alias signed out.

## Evidence

Read on 2026-12-03.

- **It has been off before.** BUG-080 (2026-02-06) turned the setting off to let webhooks through, and it was still off when BUG-387 found it on 2026-11-28.
- **The login is on now.** At 20:28Z a signed-out GET of `/api/health` on the `dev` alias, `naltrexone-university-git-dev-john-h-jungs-projects.vercel.app`, answered 302 to `https://vercel.com/sso-api`, both with `curl` and with Node's `fetch` set to `redirect: 'manual'`.
- **Nothing scheduled looks.** No file under `.github/` or `scripts/` names a `*.vercel.app` address or reads the project's protection setting.
- **The parts of an alarm exist.** `scripts/watchers/github-alert-issues.ts` keeps one issue for each alert condition, assigned to the owner so that GitHub emails them, and closes it once the condition clears. `scripts/watchers/production-release-watch.ts` is a small job built on it, with its reads injected for its tests.
- **A workflow that stops is reported, but a new one is only partly covered.** The renewal job (`src/adapters/jobs/scheduled-checks.ts`) raises `scheduled_checks_stopped` for any workflow GitHub disables for inactivity. It reports a schedule that stops without notice for three workflows only, by name: the operational alert watcher, when it has not succeeded for three days, and the release and advisory watches.

## Impact

The question bank is the product, and a copy cannot be taken back (BUG-387). A reopened preview would be noticed within a week at best, and only if that week's review makes its request. The last time, it was found after more than nine months.

## Options

1. **A scheduled, signed-out request** that expects Vercel's login and raises an issue otherwise. It needs no secret, and it tests what a stranger gets rather than a setting.
2. **Read the setting from Vercel's API.** It needs a Vercel token in CI, and the project record it would read holds the bypass value (`AGENTS.md`).
3. **Keep only the weekly request by hand.** A reopened preview can go unseen for seven days, and longer if a review skips it.

## Resolution (decided)

Option 1, proposed by this session. On 2026-12-03 the owner chose not to build it that day and asked for this record, so that it is built soon. It is one pull request:

- **The check.** A new `scripts/watchers/preview-login-watch.ts`, with its test beside it, sends one signed-out GET to the `dev` alias's `/api/health` and does not follow the redirect. Only a 302 whose `Location` is on `https://vercel.com/` counts as locked. Any other answer opens one issue through `syncAlertIssue`, assigned to the owner; its description gives the status that was read and points to the section above. The next locked read closes it. A request that gets no answer fails the run and changes no issue.
- **Where it runs.** As its own step in `.github/workflows/operational-alert-watcher.yml`, daily, whether or not the Sentry step passed. That workflow is one of the three whose stopping is reported, so no new schedule needs an entry in the renewal job.
- **The documents.** A row in `scripts/README.md`, and a sentence naming the check in the section above.
- **What it does not see.** Another way past the login, such as a Shareable Link or a leaked bypass value. That section's rules cover those.

**Until its first hosted run,** each weekly queue review makes the request by hand and advances this status's date. This prints 302:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://naltrexone-university-git-dev-john-h-jungs-projects.vercel.app/api/health
```

Any other answer may be BUG-387 again: tell the owner at once.

## Verification

- [ ] Red first: a 302 to Vercel's login opens nothing and closes an open issue. A 200, and a redirect to any other host, each open the issue. A request that gets no answer fails the run and writes nothing.
- [ ] The open path is read live without unlocking the preview: the check's read, pointed by hand at `https://addictionboards.com/api/health`, which is public by design, reports an answer that is not the login.
- [ ] After promotion, a hosted scheduled run reads the `dev` alias as locked and writes no issue. The weekly request by hand then ends.

## Related

- BUG-387, the exposure, and BUG-080, which turned the setting off. This record takes over BUG-387's Waiting row.
- BUG-377: the alarm reaches the owner as the email of an assigned issue, the route that record's last check proves.
