# DEBT-542: Nothing Watches the Preview's Login

**Status:** Resolved — on 2026-12-08, after promotion #1823, a production run and a request by hand at it both got the login, and no alert fired
**Priority:** P2
**Date:** 2026-12-03

---

## Summary

One Vercel setting, Vercel Authentication, keeps every preview deployment behind a login. Every preview shares one database, which holds the real question bank, so with the setting off anyone can reach the bank (`docs/architecture/environments.md`, "Previews Need a Vercel Login").

No scheduled job checks that the login is still there. If a person or an agent turns the setting off again, nothing raises an alarm. The only recurring check is made by hand: the weekly queue review requests the `dev` alias signed out.

## Evidence

Read on 2026-12-03.

- **It has been off before, on purpose.** BUG-080 (2026-02-06) turned the setting off to let webhooks through, reasoning that previews hold no production data. It was still off on 2026-12-01, when BUG-387 read the real bank in the previews' database.
- **The login is on now.** At 20:28Z a signed-out GET of `/api/health` on the `dev` alias (`naltrexone-university-git-dev-….vercel.app`) answered 302 with a `Location` of `https://vercel.com/sso-api` and a query (`curl`). Node's `fetch`, set to `redirect: 'manual'`, read the same status and address.
- **Nothing scheduled looks.** No file under `.github/`, `scripts/`, `app/`, `src/` or `lib/`, nor `vercel.json`, names a `*.vercel.app` address or reads the project's protection setting.
- **A private alarm path exists.** The renewal job runs daily on production (`vercel.json`) and already makes one outside check: `checkScheduledChecksRunning` (`src/adapters/jobs/scheduled-checks.ts`) reads GitHub through a gateway and raises an operational alert. An alert is a kind from a closed list and a count (`src/application/ports/operational-alerts.ts`). Sentry emails it to the owner, the watcher copies it into a GitHub issue whose title leaves the kind out (a drill's excepted), and Sentry reports the job itself stopping (`docs/architecture/observability.md`, "Operational alerts").
- **A public issue cannot carry this alarm.** The repository is public, so an issue that a job opens when the login is gone tells anyone that the bank is open. The watcher's copies leave the alert's kind out for that reason (`copyTitle` in `scripts/watchers/operational-alert-watcher.ts`).

## Impact

The question bank is the product, and a copy cannot be taken back (BUG-387). Only the weekly request by hand would notice a reopened preview.

## Options

1. **A daily signed-out request from the renewal job,** which raises an operational alert on any answer but Vercel's login. Only the owner learns which alert fired, and it needs no new secret or schedule. It is application code.
2. **The same request from a GitHub workflow,** which opens an issue assigned to the owner. It needs no application code. But the issue is public, and so is the script that opens it, so no wording hides what the issue means.
3. **Read the setting from Vercel's API.** It needs a Vercel token, and the project record it would read holds the bypass value (`AGENTS.md`).
4. **Keep only the weekly request by hand.** A reopened preview can go unseen for seven days, and longer if a review skips it.

## Resolution (decided)

Option 1, chosen by this session on 2026-12-03 after a second agent's challenge to option 2, which this session had first described to the owner. That day the owner chose not to build the check yet and asked for this record, so that it is built soon. The build is one pull request:

- **The check** sits beside `checkScheduledChecksRunning` in the renewal job and is built like it: a gateway makes the read, and the check never fails the job. It sends one signed-out GET to the `dev` alias's `/api/health` and does not follow the redirect. Its timeout is longer than that route's `maxDuration` (10 seconds), so that a slow open preview still answers within it. Only the login passes: a 302 whose `Location` is `https://vercel.com/sso-api` followed by a query. Any other answer raises a new kind in `OPERATIONAL_ALERT_KINDS`, so a login that Vercel changes alerts until the rule is updated. A request that gets no answer (a timeout or a network failure) is logged and raises nothing; a preview that cannot be reached for days is the one silent case, as a GitHub outage is for that check. The check logs its outcome on every run, the login included, because a cron run's response body cannot be read in production.
- **The address.** The tree does not hold the alias's full address, so it comes from a Production environment variable, set in Vercel before the check's release. An unset value, or one whose host does not have the alias's form (`naltrexone-university-git-dev-….vercel.app`), raises the alert without a request.
- **The documents.** A row for the new kind in `observability.md`'s table of alerts. Its first steps are the job's log line and then the Deployment Protection setting itself. An unexpected answer leaves the protection unconfirmed, not proven off, since a login Vercel changes fails a request by hand too; the job's line keeps no body, query or asked address, so the row acts on a request made now and treats what the job saw as unconfirmed, never an exposure on its status alone, until the next run's line, from a deployment whose address is confirmed, is compared with a request made then. The steps need no line, since production keeps runtime logs for an hour. Also a sentence naming the check in "Previews Need a Vercel Login".
- **What it does not see.** An opening that starts and ends between two daily runs, or another way past the login, such as a Shareable Link or a leaked bypass value. The rules in "Previews Need a Vercel Login" cover the last two.

**As built** (2026-12-06), test-first:

- `checkPreviewLogin` (`src/adapters/jobs/preview-login-check.ts`) runs in the renewal job after `checkScheduledChecksRunning`, and the job reports its outcome as `previewLogin`: `login`, `not_login`, `misconfigured`, `unanswered` or `failed`. The gateway counts every rejection of `fetch` as no answer, since a fetch rejection alone cannot establish its cause; so a `fetch` fault is logged as `unanswered`, and only a reader that fails outside `fetch` alerts as `failed`; once the answer has arrived, a failure to release its unread body is ignored. The loopback test exercises Node's fetch. Against a loopback server, Next's patched fetch returned the 302 status and its `Location` header without following the redirect. A second request to the same URL returned 200. Neither request carried a `Cookie` or `Authorization` header. Verification still requires the deployed function. Each run logs "Preview login check" with the outcome. A redirect is classified as Vercel, the preview host, another destination or unparseable. A failed log write still permits the alert and the renewal job to continue.
- The address is Production's `PREVIEW_LOGIN_CHECK_ORIGIN`: `https://`, the alias's host (`naltrexone-university-git-dev-<scope>.vercel.app`), no port, credentials, path, query or fragment. Anything else, unset included, raises the alert without a request.
- The login is a 302 whose `Location` starts `https://vercel.com/sso-api?` and has a nonempty query. The new kind is `preview_login_unconfirmed`.
- The gateway, `createSignedOutReader` (`src/adapters/gateways/signed-out-reader.ts`), sends a GET with `redirect: 'manual'` and no cookies, and waits 15 seconds, longer than the health route's 10; `tests/integration/cron-routes.integration.test.ts` ties the two. Its test reads a real redirect through Node's `fetch` from a local server.
- The documents: the kind's row and a "Watching the preview's login" paragraph in `observability.md`, the check in "Previews Need a Vercel Login" and the variable's row in `environments.md`, and `.env.example`.

Until the final production verification below passes, each weekly queue review runs the value-free signed-out check in `docs/architecture/observability.md` under "Watching the preview's login". Record a 302 with a matching login prefix and advance the due date. Tell the owner privately about any other answer.

## Verification

- [x] Red first (2026-12-06, `src/adapters/jobs/preview-login-check.test.ts`, and the job's own tests): the login raises nothing. Each of these raises the alert: a 200, a 500, a 307 to the login's address, a 302 to another host, a 302 to another `vercel.com` page (one whose path only starts `/sso-api` among them), an unset address or one of another form, and a read that fails other than by getting no answer. A request that gets no answer is logged and raises nothing. In each case the job finishes.
- [x] 2026-12-06: the gateway's read of `https://addictionboards.com/api/health` answered 200, not the login. The same day, the real check, with the real gateway and the `dev` alias's address from Vercel's alias list, never printed, logged `login` and raised nothing, so the alias's address has the form the rule expects. The open path is read live once, by hand, without unlocking the preview: the gateway's read, called on `https://addictionboards.com/api/health`, which is public by design, returns an answer that is not the login. The address rule guards the configured value, not that read.
- [x] 2026-12-07, before any promotion carries the check: `PREVIEW_LOGIN_CHECK_ORIGIN` set in Vercel Production, at the owner's request, as a Config variable on no branch. Value-free checks: it is the one entry, equal to the `dev` alias in Vercel's alias list and of the form the rule expects; the alert row's count prints 1; a signed-out request to the alias then got the login. Promotion to `main` builds the production deployment, which keeps the variables it was built with, so a later change needs a fresh production deployment.
- [x] 2026-12-08, after promotion #1823 put the check in production: `PREVIEW_LOGIN_CHECK_ORIGIN`, read value-free, is still the one Production entry and equals the `dev` alias. The owner approved running the production job by hand (`vercel crons run`) at 16:27Z, on the promoted deployment. Its only log line was "Preview login check" with `login`. A signed-out request to the alias at the same moment got a 302 with the login prefix. No alert fired: the alert watcher, run by hand at 16:37Z, read Sentry's alert history and filed nothing; its newest copy is still the 12-03 drill. The owner's Gmail could not show one, since Sentry emails another inbox. A production function is answered as a stranger is. The weekly request by hand ends.

Corrected 2026-12-06: the alert row's first step was a request by hand, read as proof the protection was off; it is now the log line and the setting, since a changed login fails both, and it covers a line the one-hour log retention dropped (CodeRabbit on #1814).

Corrected 2026-12-07: the signed-out command prints only the status and login-prefix result. Redirect logs keep fixed categories, and weekly checks continue through the paired production verification.

## Related

- BUG-387, the exposure, and BUG-080, which turned the setting off. This record takes over BUG-387's Waiting row. That row asked for a hosted run that fails on a signed-out 200. No run meets one while the preview stays locked, so the production proof here is of the login only.
- BUG-377 (closed): the drill of 2026-12-03 reached the owner by both routes an operational alert takes.
