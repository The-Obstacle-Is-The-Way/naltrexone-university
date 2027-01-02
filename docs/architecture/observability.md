# Observability

Logging, Sentry error monitoring and the operational alerts. [ADR-008](../adr/adr-008-logging-observability.md) and [ADR-026](../adr/adr-026-error-monitoring-with-sentry.md) record why it is built this way.

## Source of truth

- Implementation: `lib/logger.ts` (Pino)
- Adapter contract: `src/application/ports/logger.ts`
- Server telemetry bootstrap: `instrumentation.ts`
- Client telemetry helper: `lib/report-client-error.ts`

## Adapter logger contract

Adapters (controllers, gateways, repositories) depend on a minimal `Logger` interface:

- Methods: `debug`, `info`, `warn`, `error`
- Signature: `(context, message)`

This matches Pino’s native API so log fields stay structured:

```ts
logger.warn({ userId, attempt }, 'Retrying external API call');
logger.error({ error, eventId }, 'Stripe webhook failed');
```

## Default levels

Unless `LOG_LEVEL` is explicitly set:

- Test: `silent`
- Development / Vercel preview: `debug`
- Production / Vercel production: `info`

This behavior is covered by `lib/logger.test.ts`.

## Request IDs

The app makes no request ID of its own. Vercel puts its request ID on every
runtime log line a request writes, so one request's lines are read together
with:

```bash
vercel logs --environment production --query 'requestId:"<id>"' --since 30m
```

Route handlers and server actions log through the root logger in
`lib/logger.ts`, or the logger their container injects, which is the same one.
Do not bind a `requestId` to a logger:
`tests/request-id-logger-source-scan.test.ts` fails on a `.child()` or
`.setBindings()` call, or a `pino()` `base` or `mixin` option, that sets one.
It reads one file at a time, and the header of
`tests/request-id-logger-source-scan.ts` lists the shapes it follows
([ADR-008](../adr/adr-008-logging-observability.md#amendment--2026-12-10)).

## Retention and verification

The account APIs confirmed Sentry Developer on 2026-10-06. The project
[moved to Vercel Pro](../policies/security/information-security-program.md)
on 2026-12-22 and kept Observability Plus. Vercel [keeps runtime logs](https://vercel.com/docs/logs/runtime#limits)
for up to 30 days with Observability Plus, searchable in spans of up to 14
consecutive days. Pro without the add-on keeps one day. Capture operational
evidence promptly while the logs are available.

`lib/logger.ts` writes pino JSON to stdout. `instrumentation.ts` initializes
Sentry exception/tracing capture, with no pino integration or log forwarding.
A caught error that is only logged is not thereby a Sentry event. An alert on
such an outcome needs explicit, bounded telemetry or a retained operational
receipt; do not claim a Sentry search proves its absence.
DEBT-505 added that
path for the conditions a person must act on: see Operational alerts below. Every pino level goes to stdout, and Vercel labeled a pino warning there `info` (2026-11-23), so a `level:error` or `level:warning` query, which Vercel's own guides suggest, can miss the app's lines: search runtime logs by path or message text.

The server samples 5% of traces (`SENTRY_SERVER_SETTINGS` in
`lib/sentry-data-collection.ts`). The owner kept that rate on 2026-11-15
(BUG-331): the records' Sentry latency triggers (DEBT-450) read those traces.

Clerk's Backend API usage outlasts the logs in `clerk_backend_call_usage`
(DEBT-503 item 4, step 1). The reconcile and renewal jobs both roll the Clerk
limiter's per-minute counters up, one row per bucket with no address or session
in it, before `rate_limits` prunes them a day after their minute. A bucket's row
starts where its previous row ended, and runs hold an advisory lock, so rows
never overlap and can be added up. With on-time daily starts at 08:00 and
09:00 UTC, the two jobs run less than a day apart. Delays and missed runs
can leave a gap. After a missed day, a row starts at the oldest minute
still kept, and the gap shows
between one row's `period_end` and the next one's `period_start`.

- `busiest_minute` against `per_minute_limit` is the bucket's headroom.
- `windows_over_limit` counts the minutes that went over, per address or
  session in those buckets.
- `counted_over_limit` is the requests refused; for `call-failed` and
  `token-rejected`, item 3's alert counters, it is the failures past the alert
  threshold. It is measured against the limit at the time of the roll-up, so
  roll up before a retuned limit deploys.
- `counted` in `signed-in-session` shows whether production refreshes sessions
  Clerk signed. `session` counts every refresh-shaped request whose token the
  proxy could not verify, forged ones included. `counted` includes refused
  requests, so it measures demand; Clerk's dashboard shows the calls it served.
- A row whose `period_start` is before 2026-11-03 18:08:12Z, when BUG-374's fix
  reached production, overcounts `signed-in-session`, `signed-in-address` and `site`:
  a returning visitor's page counted up to six for one refresh.
- A row whose `period_start` is before 2026-12-22 03:04:35Z, when BUG-392's fix
  reached production, may overcount those three too: a page request that carried
  an ended session's stale cookies was counted, though Clerk was not called.
- A production check counts like a visitor and can trip a limit on purpose.
  Compare a row's busiest minute with the checks' times before reading it as
  traffic.

Each job's response reports `clerkBackendCallUsage`: `rolled_up`, `up_to_date`
when every bucket was already rolled up to the minute before last, or
`unavailable`, logged as `clerk_backend_call_usage_roll_up_unavailable`. The
owner reads the rows in production with:

```sql
SELECT bucket, period_start, period_end, per_minute_limit, busiest_minute,
  windows_over_limit, counted_over_limit, counted
FROM clerk_backend_call_usage
WHERE period_end > now() - interval '30 days'
ORDER BY bucket, period_start;
```

The proxy hands Clerk's middleware a GET the limiter did not count without its
refresh cookies (DEBT-503 item 4, step 4). When Clerk then finds the session
token expired, it does not refresh it: a page load goes through its handshake,
and a router request is answered signed out, which `auth.protect()` turns
away on a protected page; the next request is judged afresh. The proxy logs `clerk_refresh_withheld`, with nothing about the visitor. It should
be rare: a steady stream means the limiter's prediction of when Clerk
refreshes has drifted from Clerk's, so run
`lib/clerk-backend-call-limit-sdk.test.ts` against the installed Clerk.
If the runtime ever refuses to copy the request, Clerk gets it as it came, and
the proxy logs `clerk_refresh_cookie_strip_failed` and raises the alert of that
name. Any such line is a defect to fix, since every signed-in request would then
go to Clerk unchanged.

## Attributing Vercel CPU

Use `vercel metrics schema` to check available dimensions. Fetch each UTC
interval promptly. On 2026-12-28 the CLI would go back only 31 days.
Sum `function_cpu_time_ms` separately for `vercel.function_invocation` and
`vercel.middleware_invocation`, by project and environment, then by route
and request path. Count incoming requests with `vercel.cdn_request.count`.
For attribution join on `requestId` in private, split windows below the
group limit and check totals against the ungrouped counts. Keep only
aggregates in reports. A user agent is a label anyone can send.

For example, on production from November 28 through December 17, 2026,
the home route used 739 function CPU seconds. Restricting the request path
to `/` left 731 seconds across 1,357 invocations from 911 CDN requests.
Of those requests, 890 were GETs marked `pprState=resuming`. Each matched
one function POST and 446 also matched a function GET. The other 21
requests were HEADs. [Partial prerendering](https://vercel.com/docs/partial-prerendering)
combines a cached shell and dynamic rendering. None of the matching CDN
requests was a POST. The navigation and main call to action use the
visitor's own auth state, cached per request.

## Operational alerts

The server raises a condition a person must act on through the
`OperationalAlerts` port, beside the log line it already writes. The adapter
sends a Sentry event that carries the kind, a count, the cooldown window and
whether the shared cooldown held. `scrubEvent` keeps an alert event to those
fields, so it carries no request, user, breadcrumb, ID or address, whatever the
scope it was raised in held. The server sends no release-health sessions,
which would copy the scope's user past `scrubEvent`.

- **Delivery.** Each kind and fixed six-hour window opens its own Sentry issue,
  and the workflow "Operational alerts — email the owner (DEBT-505)" emails each
  new one: production only, events tagged `alert.kind`, no throttling. It does
  not depend on the default "high priority issues" workflow, so that one can be
  changed to tune ordinary error email. Keep the alerts' own workflow enabled.
  An earlier issue need not be resolved for the next alert to arrive. Both
  workflows live on the server project, `addiction-boards-server`, whose key
  no browser receives, so the browser's public key cannot fake an alert.
  Off Vercel, events are labelled `local`, so a local run never pages as
  production.
- **One kind per impact.** A kind's cooldown also hides its own next
  episode for up to six hours. So a kind holds only conditions with the same
  impact and the same first steps, and a condition that needs no one never
  alerts: otherwise a lesser alert, sent first, silences a worse one. DEBT-503
  item 3 split one sign-in kind into three for this reason, and stopped
  alerting on one client tripping its own limit.
  `page_request_refused.<request>` and `page_request_failed.<request>` are one
  kind for each of the 32 requests that our pages send. Only two of them,
  subscribing and adding a card, can raise `page_shows_old_terms.<request>`.
- **Volume.** At most one event per kind per six-hour window across all
  instances, through the Postgres limiter. If that limiter fails, or takes over
  a second to answer, the event is still sent, tagged
  `alert.shared_cooldown: unavailable`, at most once per kind per server
  instance per six hours. A slow database can therefore send one such event
  per kind while healthy.
  The `page_request_refused` kinds also share a limit of five in each window,
  because any account can set one off with a made-up request. The
  `page_request_failed` kinds share five of their own, so refusals cannot use
  those up. The three requests about paying (`createCheckoutSession`,
  `createPortalSession` and `createTrialPaymentMethodSetupSession`) stay
  outside both limits, so that others cannot hide them.
  While the Postgres limiter fails, each server counts its own five refusals.
  For failed requests and webhooks it then sends a single
  `database_unavailable` in six hours, because everything fails at once. The
  count goes on, and if it lands within ten more seconds, the alert that names
  the request or webhook follows. Otherwise a failure five minutes later asks
  again. Only a count that lands later than that, which no server waits for,
  keeps the request unnamed until the window ends.
  The log names every refusal (`page_request_refused`) and every failure
  (`Unhandled error in controller`), also one that sent no email. Two refusals
  are left out, since our pages cannot send them: an exam submission that is
  not JSON, and a form action called without form data.
  Until BUG-411 closes, so is a payment form that lacks only whom it was shown
  to, since an older page sends that.
- **Loss.** A send the SDK cannot finish is logged as
  `operational_alert_send_failed`; its cooldowns stay taken, so check Sentry's
  status and the DSN. `operational_alert_unavailable` means the proxy, or a
  page's request, could not build the alerts at all, and
  `operational_alert_shared_cooldown_unavailable` that the Postgres cooldown
  failed or was slow.
  `operational_alert_not_handed_over` means that a step before the alert
  failed: reading who is signed in, counting changed terms, or handing the
  alert to Next to send after the reply. An event Sentry refuses, for
  quota or rate limit, is dropped without a log line: a flood that uses up the
  month's quota also silences the alerts (see the flood section below). From
  `@sentry/nextjs` 11.2 the server SDK also runs Sentry's Dedupe, which drops,
  unlogged, an event that repeats the one just before it: the same message or
  first exception value, fingerprint and stack frames, whatever its tags. For
  alerts that is only a repeat of the same kind and window, such as an
  `unavailable` send straight after a `held` one, which would join that
  alert's open issue without an email. If the issue was resolved in between,
  its reopening email is lost; the next window's alert opens a new issue as
  usual.
- **Diagnosis.** The log line beside each alert carries the IDs, except the
  lines about a page's request, which never say who sent it. Start from the
  database and check the [runtime logs](#retention-and-verification) promptly.
- **Being noticed.** An alert protects nothing if it sits unread. Keep a Gmail
  filter that stars these emails, marks them important, labels them, files
  them under Primary rather than Updates, and never sends them to spam, and keep the Sentry mobile app's push notifications on
  for issue alerts. The filter keys on what every server-project alert email
  shares, not on an alert's wording. The email comes from
  `noreply@md.getsentry.com` with a subject starting with the issue's ID,
  `ADDICTION-BOARDS-SERVER-<n>`. That covers the operational alerts, the drill,
  the cron monitor's missed or failed check-in, whose title never says
  "Operational alert", and new server errors. It leaves out the weekly reports
  and the browser project's `ADDICTION-BOARDS-WEB-` issues. Those have a
  second, lighter filter, `from:noreply@md.getsentry.com
  subject:"ADDICTION-BOARDS-WEB"`, which files them under Primary and never
  sends them to spam, with no star, label or importance, so the operational
  alerts still stand out. Without it, three of the web project's six emails
  from July to November 2026 were real application errors, left unread in
  Updates. The watcher below copies each alert into a GitHub issue whose title starts with
  the same ID, and reports through a GitHub issue of its own, so the query
  names those emails too:
  `((from:noreply@md.getsentry.com OR from:notifications@github.com) subject:"ADDICTION-BOARDS-SERVER") OR (from:notifications@github.com subject:"Operational alerts may not be reaching the owner")`.
- **Drill.** The renewal job sends one `operational_alert_drill` per fixed
  30-day cycle, from the first run that claims the cycle's row in
  `operational_alert_drills`, so the inbox keeps proving the path. Its email
  reads "Operational alert drill: no action needed". The default high-priority
  workflow may also match it, so expect one or two emails; one must come from
  the alerts' workflow, whose issue link carries `alert_rule_id=6133179`. The
  job's response reports
  `alertDrill`: `raised` means Sentry accepted it, and only the inbox proves
  delivery; `not_sent` means it failed or met a cooldown and gave its cycle
  back, so the next daily run retries. A manual run (`vercel crons run
  /api/cron/send-renewal-notices`) sends one only if the current cycle's has
  not gone out.
- **Watcher.** Neither the alerts nor the drill notice their own absence: a
  stopped cron raises nothing. The renewal job checks in with the Sentry cron
  monitor `send-renewal-notices` on each run it admits. The job is scheduled
  for 09:00 UTC with [per-minute precision on Pro](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing).
  Keep the monitor's 90-minute grace for a late start or delayed check-in,
  and six minutes for completion (five minutes of runtime plus a minute for
  reporting). These are alert tolerances. A missed run gets no automatic retry.
  The daily GitHub Actions job "Operational alert watcher"
  (`scripts/watchers/operational-alert-watcher.ts`) is scheduled to read
  Sentry at 11:37 UTC. Allow one hour beyond the daily interval for delays.
  At the scheduled read, a normal 09:00 check-in from yesterday is already
  over 26 hours old. The watcher keeps one GitHub issue, "Operational alerts
  may not be reaching the owner", open while any of the following holds.
  - the last check-in is more than 25 hours old or its status is not `ok`;
  - the monitor is disabled or muted;
  - the uptime monitor or its workflow (Uptime, below) is missing, disabled or
    differs from its recorded setup;
  - the alerts' workflow is disabled or differs from its recorded setup;
  - the workflow has sent nothing in 32 days, though the drill makes it send
    every 30 (Sentry keeps the drill's own event for 30 days only, so the
    workflow's last send is read);
  - more than 80% of the organization's 5,000 monthly errors were used in the
    last 30 days;
  - Sentry dropped server-project errors in the last two days;
  - the workflow fired for 100 or more issues in a week, more than it copies
    in one read (below);
  - or a read fails: a server error or no answer is tried once more, and a
    refusal names its HTTP status.

  It closes the issue once every check passes. It reads Sentry with the
  repository secret `SENTRY_WATCHER_TOKEN`: in Sentry, Settings → Custom
  Integrations → Create New Integration → Internal Integration, with Read on
  Project, Organization and Alerts and nothing else. Without the token the
  issue says the watcher is not configured. It assigns the issue to the
  repository owner, as every job whose issue is for the owner does: GitHub
  emails about an issue GitHub Actions opens only the repository's watchers
  and the issue's assignees (BUG-377). An assignment emails the owner only
  while their notification settings (github.com/settings/notifications) send
  participating notifications by email. The release watch's assigned issues
  showed that they did on 2026-11-14, and each drill's copy checks it again.
- **Copies.** Sentry's email can go missing: on 2026-11-03 the workflow fired
  for the drill and no email arrived (BUG-377). So the watcher also copies
  each issue the workflow fired for in the last seven days into a GitHub issue
  assigned to the owner, a second route through another provider. It reads
  the workflow's fire history, so a copy arrives when the watcher next runs,
  a day or more after the alert. The repository is public, so a copy's title
  is the Sentry issue's ID and "Operational alert", never the alert's kind;
  only the drill's copy keeps the drill's title. The copy links the Sentry
  issue, which names the alert. Each Sentry issue is copied once, and stays
  open until closed. A copy that cannot be written, or a full page of fire
  history, is a finding in the watcher's issue. Each month's drill therefore
  arrives by both routes: the alerts' workflow's email, told from the default
  workflow's by the `alert_rule_id` in its link (Drill, above), and the copy
  from `notifications@github.com`. A Sentry email from the default workflow
  alone does not count, since the copy comes from the alerts' workflow's fire
  history whether or not its email arrived. A drill missing either means that
  route has failed. If the email is the one missing, one change not yet tried,
  and not proven to help, is to have the workflow email the owner directly
  rather than issue owners (BUG-377, option 2). That change is the owner's,
  made in Sentry; the watcher then reports the workflow as changed until
  `EXPECTED_WORKFLOW` in its script matches.
- **Uptime.** Nothing above loads the site. In the December 2026 hosting pause,
  the only alarm was a missed renewal check-in, so that finding now says to
  load the site first. Sentry's uptime monitor, "Live site: home page answers
  (DEBT-548)", is on the server project. It requests
  `https://addictionboards.com/` every five minutes, and fails on any final
  answer outside 200 to 299, on a DNS fault, or after 10 seconds. Three failures
  in a row, so 10 to 15 minutes of outage, open an issue, and the workflow "Uptime
  monitor: email the owner when the live site is down (DEBT-548)" emails it the
  way the alerts' workflow does. One success resolves the issue. The next outage
  reopens the same issue and emails again. On 2026-12-23 Gmail put the second
  test's email in the same conversation as the first.
  - Load the site first. If Vercel has paused it, check usage and billing
    and follow the [resume procedure](./environments.md#vercel-skew-protection-analytics-and-budgets).
    Otherwise check the latest production deployment and the domain in Vercel.
  - Vercel can serve the home page from cache. A pass leaves the database,
    sign-in, Checkout and webhooks untested.
  - Just before the first live sale, move this monitor to `/api/health`, which
    queries the database. The owner deferred the move on 2026-12-31 (DEBT-556):
    a check this often can keep the database's compute awake, which adds a
    recurring cost. Until then, check `/api/health` by hand during releases and
    incidents. To move it:
    1. Estimate the extra compute hours from recent idle time, at Neon's
       current rate. Confirm the cost and how often to check with the owner. A
       slower check also delays the alert that the site is down. If the owner
       declines, stop here: keep the home-page check, and give the
       [checklist item](../business/README.md#before-the-first-live-sale) a
       `due` date to ask again.
    2. Check that production `/api/health` passes. If it fails, that is an
       outage: fix it before going on.
    3. Change `EXPECTED_UPTIME_MONITOR` in
       `scripts/watchers/operational-alert-watcher.ts`, with a failing test
       first. Include the interval if it changes. Keep `WATCHED.siteUrl` for
       diagnosis.
    4. Change the monitor in Sentry when that release goes live. Tell the owner
       first, since failed checks send a real outage email. If a customer has
       already paid, change it straight after step 2 instead. The watcher then
       reports the change until step 3 reaches `main`.
    5. Allow several checks, then confirm that Sentry records passes.
       `app/robots.ts` disallows `/api/` for every crawler, which may block
       Sentry's checker. If Sentry's checks fail or never arrive while step 2
       still passes, go back at once, so the site keeps an uptime check:
       - Point the monitor at the home page again, at its old interval, and
         undo step 3, on `dev` too.
       - Tell the owner that the database check is still off, and give the
         checklist item a `due` date.
       - Open a record for the cause, citing DEBT-556.
    6. Run the watcher. Update this section, including what a failure now
       means, and the monitor lines in [Security](./security.md) and
       [Capacity](./capacity.md).
  - A check that meets a server error can also record one, with a user agent
    that contains `SentryUptimeBot`. That is at most 288 errors a day, against
    the plan's 5,000 a month.
  - The email matches the Gmail filter above. The watcher makes no GitHub copy
    of it.
  - The Developer plan includes one uptime monitor, so change this one rather
    than adding another, and then what the watcher expects. The watcher reads
    the monitor's settings, not its results.
  - To test it, point the monitor at a missing page, checked every minute, then
    restore it. Tell the owner first: the email looks real. Allow a few minutes
    after any change: on 2026-12-23 the first test took six failures to raise
    the alarm and the next one three.
- **Watching the watcher.** GitHub disables a public repository's scheduled
  workflows after 60 days without activity, without notice, and a watcher that
  stops looks like one with nothing to report. So the renewal job checks the
  GitHub side each day, as the watcher checks the job: it reads the
  repository's workflows from GitHub's API and raises
  `scheduled_checks_stopped` when any workflow is disabled for inactivity, or
  the watcher is not active or has not succeeded for three days. Either system
  stopping is reported through the other. GitHub can also stop a schedule
  without notice (DEBT-523), so the same alert covers the release watch and
  the advisory watch: either one missing or not active, or with no successful
  scheduled run for a day. A manual run does not count, and a run is dated by
  when the scheduler created it, so neither a dispatch nor a re-run hides a
  stopped schedule. A keep-alive commit or API call is
  not used: it works around GitHub's rule, and GitHub disabled the best-known
  keep-alive action's repository for a terms violation. The job reports the
  check as `scheduledChecks`: `running`; `stopped`; `unreadable`, alerted as
  `scheduled_checks_unreadable`, when GitHub refused the read or answered in
  an unexpected shape, since an expired or revoked token would otherwise stop
  the check silently; or `unavailable` for a rate limit or a GitHub outage,
  which passes and is only logged with its HTTP status. The check reads
  GitHub with `GITHUB_READ_TOKEN`; without it, a rate limit is the missing
  token, not a passing condition, so it alerts as
  `scheduled_checks_unreadable`, as does a token the request header refuses.
  The log names the reason and status. One case stays silent: GitHub
  unreachable from Vercel for days, which would also stop the watcher's own
  runs; the monthly drill email then still arrives through Sentry.
- **Watching the preview's login.** The renewal job requests the `dev` alias's
  `/api/health` signed out each day using Production's `PREVIEW_LOGIN_CHECK_ORIGIN`.
  It checks the form of the alias. The owner confirms the scope against Vercel's
  Domains page for the `dev` branch. A 302 with a raw `Location` starting with
  `https://vercel.com/sso-api?` and a nonempty query gives `login`. The job
  logs its outcome as "Preview login check" and returns it as `previewLogin`.
  Any other HTTP answer (`not_login`), a missing or malformed setting
  (`misconfigured`), or a failure outside the fetch call (`failed`) raises
  `preview_login_unconfirmed`. The check logs redirects by category only.
  It suppresses tracing for its fetch so Sentry does not receive the alias.
  A fetch rejection, including the 15-second timeout, gives `unanswered` and
  raises no alert. Repeated rejections can leave the protection unconfirmed
  indefinitely. The alert watcher's public copy omits the alert kind.

  For a signed-out check, set `preview_origin` in your shell to the HTTPS
  branch alias shown for this project's `dev` branch, with no trailing slash.
  Use plain curl (7.84 or newer). This discards the body and prints only the
  status and whether the raw redirect starts with the expected login prefix
  and has a nonempty query. A status of 000 means curl received no HTTP response.

  ```sh
  curl -q -s --max-time 15 -o /dev/null -w '%{http_code}\n%header{location}\n' \
    "${preview_origin}/api/health" |
    awk 'NR == 1 {print "status=" $0} NR == 2 {print "login_prefix=" ($0 ~ /^https:\/\/vercel[.]com\/sso-api[?][^#]/ ? "true" : "false")}'
  ```

- **Checking Checkout consent (DEBT-552).** After dispatch and the notice
  deadline checks, the daily 09:00 UTC renewal job reports `checkoutConsent`.
  Its `missingConsents` and `missingAcknowledgments` count distinct current
  Stripe subscriptions with each gap. It reads only stored rows. The daily
  reconcile can move a customer's stored row to their new subscription, but
  neither job sees a customer with no stored row. The check includes canceling
  rows and gives the webhook one hour from service start. Only a null start
  uses the row's creation time, which survives a returning buyer's new
  subscription.
  A scheduled job with no gaps logs `Checkout consent check completed` with
  both counts zero. Gaps repeat while present. A read failure returns
  `unreadable` and alerts separately. A green cron response or silence in
  Sentry alone cannot establish a clean check. After a change to this
  check, verify its first scheduled run and this log on the deployed revision.
  Record only the result and any escalation, without counts or IDs.
- **Watching the reconcile.** The daily Stripe reconcile is the repair path
  behind the webhooks, and nothing else notices it stop (DEBT-501 item 9). Each
  scheduled full run (`dryRun=false&scope=all`) records its start in
  `stripe_reconcile_runs` once `CRON_SECRET` passes, and its finish, with the
  failed rows' subscription IDs, when its reconciliation returns with a row
  that did not fail or with no rows. The renewal job then raises
  `stripe_reconcile_stopped` when no run started in the past day, or an
  unreported run started more than the route's 60 seconds ago with no finish,
  and `stripe_reconcile_row_failing` when one subscription failed in each of
  the last three finished runs. It reports the check as `stripeReconcile`:
  `reconcile` is `running`, `stopped` or `unreadable` (the runs could not be
  read, which is only logged), and `failingRows` counts the subscriptions
  that failed every time. Only a sent stop alert marks its runs reported, so a
  suppressed or failed one leaves unfinished runs for the next watch. Keep
  the 24-hour threshold. With daily starts at 08:00 and checks at 09:00 UTC,
  yesterday's on-time start is about 25 hours old. The watch alerts on a
  gap **longer than** 24 hours between the last actual start and the check.
  If yesterday's start was at or after 09:00 and today's check is at 09:00,
  a missed start can go unnoticed if the next run starts before the next
  check. A delayed run can also race the watch. Check the actual timestamps.
  Read all unreported unfinished runs so a later
  success cannot hide one after a missed watch. At initial setup with an
  empty table, a watch before the first recorded start also alerts.
- **A known repeat.** A drill whose send Sentry did not confirm gives its
  cycle back even if Sentry received it, so while flushes fail the owner may
  get a drill email each day.
- **Sentry configuration.** Set by hand on 2026-10-08 and 2026-10-09, and
  read back from Sentry's API on 2026-11-15. The watcher checks the monitor
  and the alerts' workflow, not these:
  - the server project's privacy settings, copied from the web project:
    server-side scrubbing, its default rules, IP scrubbing and the same
    sensitive fields;
  - its default "Send a notification for high priority issues" workflow,
    production only and throttled to 30 minutes, like the web project's;
  - workflow 6142118, "Cron monitor: email the owner on a missed or failed
    check-in (DEBT-505)", on the `send-renewal-notices` monitor: production,
    a new, regressed or reappeared issue, and the alerts' workflow's email
    action. It reports a stopped renewal job even if GitHub stops the watcher.
- **Token expiry.** `GITHUB_READ_TOKEN`, set on 2026-10-08, expires about a
  year after its creation; the exact date is in the owner's GitHub token
  settings. An expired token raises `scheduled_checks_unreadable`.
- **An unchecked start.** No production check covers the proxy's start: its
  alerts are raised through `waitUntil` from another bundle, which the drill,
  raised by the renewal job, never takes. Only the proxy's tests cover it.

| Kind | Meaning | First steps |
| --- | --- | --- |
| `renewal_notice_deadline_missed` | An annual subscription renews within 30 days, and either the annual reminder or the renewal notice has no row still marked `accepted` or `delivered`. A reported bounce can reopen this gap. | Find its `renewal_notice_deliveries` rows. The job scheduled for 09:00 UTC rechecks daily, so the alert recurs while the gap stands. Escalate to the [owner and counsel](../business/README.md#dated-and-recurring-checks) for a remedy (DEBT-414 F07). |
| `anniversary_reminder_deadline_missed` | The monthly renewal that extends service past a twelve-month mark falls within 30 days with no reminder sent. | As above, for the anniversary reminder. |
| `renewal_notice_send_by_cutoff_passed` | Dispatch refused a notice because its send-by cutoff had passed. | The row is `terminal_failure` with `send_by_cutoff_passed`. Find why it was not sent in time. |
| `renewal_notice_outcome_unknown` | The email provider's answer was ambiguous, or the next daily run found a send attempt still unfinished 15 minutes after it started, so the notice is quarantined and never resent automatically. | The row is `outcome_unknown`, unless Resend's report has since settled it: `delivered` needs nothing more. Otherwise check Resend before sending it again, then requeue it with `pnpm notice:requeue`, as [the requeue guide](../guides/operations/requeue-renewal-notice.md) describes. For a reminder this is urgent: it must go out before its send-by cutoff, 30 days before renewal, which leaves nine days at most. |
| `renewal_notice_terminal_failure` | A refusal, bounce, failure or suppression stopped delivery. Dispatch also alerts on replay of a known failed email, acceptance behind a different email’s failure, corrupt payload evidence or missing anniversary facts. | Check every matching email, including failed IDs in the requeue audit. A failure added only to that audit leaves the outcome unchanged and raises no separate alert. Follow [the requeue guide](../guides/operations/requeue-renewal-notice.md). Acknowledgments have no deadline backstop; reminders need recovery before their send-by cutoff. Immutable payload corruption needs owner repair, not repeated requeues. |
| `checkout_stripe_holds_unrecorded` | A refused checkout could not record the subscription Stripe already holds (BUG-321). | Compare the user's subscription row with Stripe. The reconcile cron updates only rows that exist, so a missing row waits for the subscription's next webhook; resend its latest event from the Stripe Dashboard to record it now. |
| `clerk_backend_call_limiter_failed` | The sign-in limiter's database call failed, so it is letting requests through (BUG-323). | Check the database. While it fails, only the firewall rule bounds Clerk's Backend API calls. |
| `clerk_site_limit_reached` | BUG-323's site-wide sign-in limit refused requests that would make Clerk call its Backend API (DEBT-503 item 3), so returning visitors everywhere wait for a later minute's window. Other per-address and per-session refusals are the limits working on one client, so they are logged as `clerk_backend_call_refused` with their `limit` and never alert, unless an address's signed-in bucket refused them (`clerk_signed_in_limit_reached`). | Turn on Vercel's Attack Challenge Mode (Firewall) until it stops. In Vercel's logs, `clerk_backend_call_refused` lines show whether many addresses are tripping their own limits too. |
| `clerk_signed_in_limit_reached` | With `CLERK_JWT_KEY` set, one address sent more than 200 refreshes a minute of sessions Clerk signed, each within its own session's limit, which only those sessions can count toward (DEBT-503 item 4), so people there waited up to a minute. One session over its own six a minute is refused before its address's bucket, logged as `limit: signed-in-session`, and never alerts, since any account can trip it. | In Vercel's logs, find `clerk_backend_call_refused` with `limit: signed-in-address`. Many people on one network returning together is the usual cause: raise `CLERK_BACKEND_CALL_SIGNED_IN_RATE_LIMIT`. One account signed in many times over could also fill it; if one address persists, look for it in Clerk's dashboard. |
| `clerk_backend_calls_refused` | Clerk refused or failed our calls (DEBT-503 item 3): it answered 429 to a user lookup, so sign-up and checkout fail; or more than 10 session refreshes and handshake nonce lookups failed at Clerk in a minute, so visitors were sent through Clerk again or signed out. | In Vercel's logs, find `clerk_backend_call_refused` with `limit: clerk`, and `clerk_backend_call_failed` with `call: refresh` or `handshake`. A refresh line's `code` is the error Clerk's Backend API gave, such as `too_many_requests` when the allowance is spent; `unrecognized` means Clerk's reason did not end in a short identifier, so the error is unknown. Check Clerk's status page and the dashboard's usage: the allowance may be spent, or Clerk may be failing. If `clerk_site_limit_reached` came too, follow it. |
| `clerk_signing_keys_unavailable` | Clerk's middleware could not fetch Clerk's signing keys from the Backend API (DEBT-503 item 3), so every signed-in visitor on that server instance was signed out until a fetch succeeded. | Check Clerk's status page. In Vercel's logs, `clerk_backend_call_failed` with `call: keys` shows how long it lasted. With `CLERK_JWT_KEY` set, as in Production since 2026-10-11 (DEBT-503 item 5), the middleware verifies tokens without these keys, so this fires only where the key is unset or unreadable (`clerk_jwt_key_unreadable` in Vercel's logs): [set it](./environments.md#clerk-jwt-key-production). |
| `clerk_refresh_cookie_strip_failed` | The runtime refused to copy a GET without its refresh cookies, so the proxy handed Clerk's middleware the request as it came (DEBT-503 item 4). While it fails, Clerk can refresh a session the limiter did not count, spending its Backend API allowance uncounted. | In Vercel's logs, find `clerk_refresh_cookie_strip_failed` and its error. If it began with a deploy, and the [rollback list](../guides/release/promote-to-production.md#keyed-action-output-compatibility) allows the one before it, roll back with Vercel's Instant Rollback, then fix the copy in `withoutRefreshCookies`. Otherwise, fix forward. |
| `clerk_session_tokens_rejected` | More than three session tokens failed their signature check in a minute (DEBT-503 item 5). With `CLERK_JWT_KEY` set, this is every signed-in visitor being signed out because the key no longer matches Clerk's; without it, someone is sending forged tokens. | In Vercel's logs, count `clerk_session_token_rejected`. If `CLERK_JWT_KEY` is set in Production, compare it with the key Clerk publishes ([Deployment Environments](./environments.md#clerk-jwt-key-production)); remove it or set the new key, then redeploy. Otherwise, someone is sending forged tokens; if it persists, turn on Vercel's Attack Challenge Mode. At most one email per six hours. |
| `stripe_reconcile_stopped_early` | The daily Stripe reconcile stopped before its last page: its 40-second budget or page cap ran out, or Stripe rejected a page (DEBT-501 item 1). Nothing resumes it, so later rows miss their repair. | In Vercel's logs, find the reconcile's "stopped early" warning, with its reason and resume offset. A budget or page-cap stop means the table has outgrown one run: DEBT-501 item 1's oldest-first order is due. A rejected page is a Stripe failure: check Stripe's status, then run the cron again. |
| `stripe_reconcile_stopped` | The daily Stripe reconcile has stopped (DEBT-501 item 9). No scheduled full run (`dryRun=false&scope=all`) started in the past day, or one started more than its 60 seconds ago with no finish recorded: the run was killed, its reconciliation threw, every row failed, or the rate limiter refused it or was unavailable. Webhooks still sync each subscription, but nothing repairs drift or duplicates while it is stopped. The renewal job checks each day, and a sent alert marks the runs it counted as reported. | In Vercel's logs, find the reconcile route's runs around 08:00 UTC. No request at all points at the cron schedule, a failed deployment or a firewall rule; a 401 at `CRON_SECRET`; a 500 or "Stripe subscription reconciliation failed" at the reconciliation; "Reconcile run start not recorded" or "…finish not recorded" at the database. Fix the cause, then run the route by hand with the cron's query and `CRON_SECRET`, and check that the next day's run starts and finishes. |
| `stripe_reconcile_row_failing` | One subscription failed in each of the last three finished reconcile runs (DEBT-501 item 9). A row whose Stripe listing fails never reaches duplicate detection, so it could hide a duplicate. The count is how many subscriptions failed every time. | In Vercel's logs, find "Stripe subscription reconciliation failed" for the row in each of the last three runs, and fix what makes its Stripe lookup or write fail. Until it passes, check that customer's subscriptions in the Stripe Dashboard by hand. |
| `stripe_duplicate_subscription` | A customer holds, or held, a second live Stripe subscription (BUG-343). A Checkout completed beside another one, the webhook kept the stored subscription over an entitled competitor, or the daily reconcile found duplicates, whether or not it could cancel them. Its count is what the first check in the six-hour cooldown found; later checks in that window are suppressed. | In Vercel's logs, find the line logged beside it: "Checkout session completed while another live subscription existed", "Another subscription Checkout completed for the same customer", "Kept the stored subscription over an entitled competing one", or one of the reconcile's "Canceled duplicate Stripe subscriptions", "Detected duplicate Stripe subscriptions (dry-run)", "Duplicate Stripe subscriptions already canceled externally" and "Stripe subscription reconciliation failed" (with `hadDuplicates: true`). If the [runtime logs](#retention-and-verification) have expired and the duplicate is still live, run the reconcile with `dryRun=true&scope=all` to log it again. The reconcile reads only customers with a local subscription row (`src/adapters/jobs/reconcile-stripe-subscriptions.ts:70-73`), so if it logs nothing, search Stripe's Dashboard for customers with two live subscriptions. A dry run still writes: it stores each row's reconciled subscription and customer mapping, and ends a canceled subscription's consent record, as a full run does; it skips only the duplicate's cancel (`src/adapters/jobs/reconcile-stripe-subscriptions.ts:246-306`). Start every search below at the latest 08:00 UTC at or before the alert: the reconcile is scheduled then with [per-minute precision on Pro](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing#cron-job-limits-by-plan), and a run lasts at most 60 seconds, so this covers any run in progress when the alert fired, whatever raised it, which the alert does not say. Once the reconcile has canceled it, look instead at the subscriptions canceled by the reconcile runs from that start through the first run after its six-hour cooldown ends (the cooldown is per kind, so it can hide another customer's duplicate), and through the run after any that raised `stripe_reconcile_stopped_early`, which may not have reached the customer, or those runs' `customer.subscription.deleted` events; Stripe lists events for 30 days, so do this promptly. If the reconcile did not cancel a duplicate, list every `customer.subscription.deleted` event from that start through the first run after its cooldown ends, and through the run after any that raised `stripe_reconcile_stopped_early`, whatever canceled it, and check each affected customer. Both searches end at a run that can be a day after the alert: until it has run, keep the incident open, and search again once it has. Count a run within six hours after a `stripe_reconcile_stopped_early` alert as stopped early too, since that alert's cooldown can suppress its own. In Stripe's Dashboard, open that customer: cancel the duplicate immediately if the daily reconcile has not (it runs at 08:00 UTC and refunds nothing), and refund any charge on it by hand. The duplicate is the one the reconcile does not keep: it keeps an active, trialing or past-due subscription first, then the one whose period ends latest, then the one whose subscription ID `localeCompare` orders first (`src/domain/services/subscription-canonicalization.ts:21-43`); when in doubt, and the customer has a local subscription row, wait for its run. Then check the kept subscription's open invoices: Stripe's cancel stops automatic collection of all the customer's finalized invoices, so resume collection on any it stopped. Then confirm the customer's row names the kept subscription with an active, trialing or past-due status; with no row stored, the canceled duplicate's own events can write it first (`src/domain/services/subscription-write-guard.ts:28`). If there is no row, resend the kept subscription's latest `customer.subscription` event from the Stripe Dashboard: each subscription event reads the subscription from Stripe again (`src/adapters/gateways/stripe/stripe-webhook-processor.ts:667-675`), but a resent event already recorded as processed stops before writing (`src/adapters/controllers/stripe-webhook-controller.ts:635-646`). If the row names the duplicate and still shows it active, trialing or past-due, resend the duplicate's `customer.subscription.deleted` event and confirm the row shows it canceled, since a write to the subscription the row names passes the write guard (`src/domain/services/subscription-write-guard.ts:29-33`). Then run the reconcile again as above and check again: it reaches every customer with a row unless it stops early or fails on that row, and in a dry run too it writes the subscription it keeps (`src/adapters/jobs/reconcile-stripe-subscriptions.ts:120-232, 266-292`), which replaces a stored row that is not entitled (`src/domain/services/subscription-write-guard.ts:35-37`). If the row still shows the duplicate as entitled after that, which a write that read it before its cancellation can cause on any deployment without BUG-390's fix, the row keeps granting access until its stored period ends (`src/domain/services/entitlement.ts:13-21`). From then it no longer counts as entitled, so the reconcile's next run, at 08:00 UTC or by hand, can write the subscription it keeps (`src/domain/services/subscription-write-guard.ts:13-21, 35-37`); check the row again after it runs. The reconcile reads one page of up to 100 of the customer's subscriptions, canceled ones included (`src/adapters/jobs/reconcile-stripe-subscriptions.ts:120-135`), so for a customer with more it may not see the kept one. No webhook event writes the row while the subscription's `user_id` metadata names no row in `users`, since such an event is recorded as processed without a write (`src/adapters/controllers/stripe-webhook-controller.ts:743-756`), or while it has no `user_id` metadata, since such an event is skipped (`src/adapters/controllers/stripe-webhook-controller.ts:830-839`). Automatic refunds were declined on 2026-11-15 (BUG-343). |
| `checkout_consent_unusable` | A local completion lacks usable evidence, has conflicting evidence, or cannot be tied to the stored subscription. This includes a rejected or replaced trial. The separate conversion alert applies to the trial the account still holds. | **Act the same day: [recovery expires](integrations/stripe.md#act-the-same-day).** Find every `Checkout consent needs review` in the window and follow [Checkout recovery](integrations/stripe.md#recovering-checkout-consent). |
| `checkout_consent_missing` | The daily check found current subscriptions without an initial Checkout agreement, including webhooks that never arrived. | **Act the same day: [recovery expires](integrations/stripe.md#act-the-same-day).** Use the [private lookup](integrations/stripe.md#current-subscriptions-missing-a-checkout-agreement-or-copy) and check the original completion. |
| `checkout_acknowledgment_missing` | An initial Checkout agreement exists without a linked acknowledgment in any status. | Check the agreement and delivery history privately with the owner. Never automatically send to a new address. |
| `checkout_consent_check_failed` | The daily query failed. The count of one means a failed check. | Inspect `Checkout consent check failed` and database availability, fix the read and verify a completed check. Treat coverage as unknown until then. |
| `trial_consent_unusable` | A trial Checkout delivery could not prove the offer, including the accepted text, matching end and minimum seven days (DEBT-414 F19b). This attempt recorded no new agreement or acknowledgment. An earlier one may exist. The app requires matching Checkout consent to add a card. Or a card the app refused was already in use on a subscription past its trial, so it may have been charged with no consent on record. A different or unrecognized paid plan also alerts when the app recovers the original agreement for a card saved in time. | For "The paid plan does not match the saved trial card agreement", compare the charge with the original agreement and follow the support procedure below. For a refused card, find "A refused trial card may already have been charged without its consent on record" in Vercel's logs for the subscription, and refund any charge. Otherwise, find `Checkout consent needs review` and its companion warning in Vercel's logs. Check for existing consent, prior sends and conversion or charges before assuming the trial will end unpaid. Follow [Checkout recovery](integrations/stripe.md#recovering-checkout-consent). Search promptly, before the trial ends. The [runtime log window](#retention-and-verification) is up to 30 days with Observability Plus or one day on Pro without it. If the logs have expired, compare Stripe's recent trials against the original agreements and delivery history. Follow [the support procedure](../policies/security/support-cancellation-procedure.md#6-a-trial-whose-consent-record-does-not-match) before the trial ends. A burst means the app and Stripe disagree on the offer: stop new trials and fix it. Silence after a rollback proves nothing, because a build from before F19b records no consent for these trials and has no such alert ([Stripe guide](integrations/stripe.md#checkout-rules)). |
| `scheduled_checks_unreadable` | GitHub refused the renewal job's read of the repository's workflows, or answered in a shape it cannot read. | Check `GITHUB_READ_TOKEN` in Vercel Production: it may be missing, expired or revoked. Replace it with a fine-grained token, read-only Actions access to this repository only, and redeploy. If the token is fine, GitHub's API may have changed. |
| `scheduled_checks_stopped` | A scheduled GitHub workflow is disabled for inactivity; the operational alert watcher is not active or has not succeeded for three days; or the release watch or the advisory watch is missing, not active, or has had no successful scheduled run for a day. | The alert carries only a count, so start in GitHub's Actions tab. Re-enable each disabled workflow (`gh workflow enable <file>`), and open the watcher's latest run to see why it failed. For a watch, list its scheduled runs with `gh run list --workflow <file> --event schedule --limit 100 --json createdAt,conclusion`. The check dates a run by `createdAt`, which a re-run keeps; the plain listing shows a re-run's latest start instead. If runs were created in the day before the alert and failed or have not finished, read the latest one. If there were none, the schedule is late or has stopped, since GitHub has left more than a day between a watch's runs (DEBT-543). Dispatch the watch by hand meanwhile (`gh workflow run <file> --ref main`); neither a dispatch nor a re-run of an old run clears the alert. In this no-run case only, a successful scheduled run created after the alert means the schedule was late, and nothing needs repair until another daily check alerts; a failed one is read as above. If none comes, the next promotion's merge into `main` usually resyncs GitHub's schedules. A workflow other than the watcher and the two watches that is disabled by hand is not alerted on. |
| `preview_login_unconfirmed` | The daily check could not confirm that Vercel Authentication guards the `dev` preview. Every preview shares the real question bank. | Keep the incident private. Check Deployment Protection immediately. If Vercel Authentication is off, restore it and tell the owner privately. Run the signed-out check above and visit the health route in a signed-out private window. The app's own health JSON means the preview is reachable now. Tell the owner privately at once. Never print the Vercel project record. It holds the bypass value. Read "Preview login check" in the renewal job's runtime logs within one hour of the alert. This response target still applies with [longer retention](#retention-and-verification). If the line is unavailable, continue with the configuration checks. Count the Production entry with `vercel env ls production 2>/dev/null \| grep -c '^ *PREVIEW_LOGIN_CHECK_ORIGIN '`. Expect 1. Confirm in the dashboard that its value matches this project's current `dev` alias and was in place before the running Production deployment was built. Correct a missing or wrong setting and redeploy Production. An error page, an expired log, or a later login leaves the earlier response unconfirmed. Tell the owner and watch for the next renewal invocation scheduled for 09:00 UTC (`vercel.json`), allowing for a delayed start. Make the signed-out request during that invocation and compare its result with the job log. Both requests must reach the login to close the alert. If they disagree, investigate how the function sent its request. A `failed` line points to the job or reader. If Vercel appears to have changed its redirect, independently verify the new destination as Vercel's sign-in page before updating the rule. |
| `page_request_refused.<request>` | The server refused what a page or form of ours sent for a signed-in visitor (DEBT-559). Learners type very little and the page checks it first, so that part of the page probably fails for everyone who uses it that way. Changed terms on Pricing or Add a card are not counted: a working page can meet them once (`page_shows_old_terms`). | In Vercel's logs, find `page_request_refused` with that `request`. Its `message` and `fields` say what was refused, never what was sent; `_root` is the input as a whole. Search `app/` and `lib/` for the request's name, open the page that uses it and try it. If it began with a deploy, compare what the page sends with the input check of that request, then fix forward, or roll back to a release that [may still serve](../guides/release/promote-to-production.md#keyed-action-output-compatibility). If the page works, the cause was harmless: a tab open since [before the last release](../guides/release/promote-to-production.md#input-compatibility), a browser extension that changes what the page sends, or a made-up request. Any account can send one, and this alert accepts that because a real one means a broken page. |
| `page_request_failed.<request>` | A page or form of ours asked for something, and our own code, the database, Clerk or Stripe failed it (DEBT-559). The visitor got an error instead. The first one alerts, signed in or not, because the fault is ours. | In Vercel's logs, find `Unhandled error in controller` with that request as its `action`. In `err`, `sqlState` or `constraint` point at the database, `networkCode` at a lost connection, `vendorCode` at Stripe or Clerk. `fields` means that our own reply failed its check: the request may have been carried out, and the learner's data may hold something that the check does not expect. If it happened once and the same button works, it was a passing fault. If it began with a deploy, fix forward, or roll back to a release that [may still serve](../guides/release/promote-to-production.md#keyed-action-output-compatibility). |
| `webhook_failed.<provider>` | Stripe, Clerk or Resend sent us an event with a good signature, and our own code failed it (DEBT-559). Two failures before the signature check alert too: our limiter could not count the request, or Resend's webhook has no signing secret. A bad signature never does, since anyone can send one. | In Vercel's logs, find the provider's line: "Stripe webhook failed", "… validation failed", "… payload invalid", "… rate limiter failed" or "… is not configured". All three providers send an event again for hours or days until we accept it. So check in the provider's dashboard whether it has gone through since. If it has, it was a passing fault. If not, find the cause, and resend the event after the fix. An event that we cannot read is answered with 400 and keeps failing: compare its shape with our schema. |
| `database_unavailable` | A request or a webhook failed, and the database did not answer the alert's own count within a second (DEBT-559). So probably every request fails. This one alert stands for all of them. | Check Neon's status page and the database's compute and connections. In Vercel's logs, `Unhandled error in controller` shows what fails and since when. If the site works, the database was slow for a moment, and the failure has another cause: find that line and follow `page_request_failed`. |
| `completed_checkout_unconfirmed` | Someone came back from Stripe and read that the checkout failed, or that the page could not confirm it, although Stripe says that it is complete (DEBT-559). It also goes out when our database or Stripe itself failed before Stripe could say so; then the visitor may not have paid. A buyer may try to buy again. | In Vercel's logs, find "Checkout success validation failed". Its `reason` says what was missing, such as `unknown_plan` for a price that our settings do not name. Without that line, the page ended in an error: look for it in the server's Sentry project at `/checkout/success`, such as a database that did not answer. Check the buyer's subscription row: the webhook usually records the purchase by itself. Every buyer may meet the same fault, so fix it first, then write to the buyer. |
| `page_shows_old_terms.<request>` | The server refused to sell under terms that had changed, twice within the same half hour to the same learner (DEBT-559). Once is ordinary: the page then shows the new terms. Twice means that it still shows the old ones, so nobody can subscribe or add a card there. | Sign in, open Pricing, or Add a card in Billing, and reload it. A trial offered on Pricing must end a little over seven days from now, and the one in Billing when that learner's trial ends. If the page shows something older, it comes from a cache or a deploy made it static: make it dynamic again. Two tabs that were both open since before a change of terms can also cause this alert, and need nothing. |
| `operational_alert_drill` | A drill: the renewal job sends one per fixed 30-day cycle, through the same path as the deadline alerts. | None; its email proves the path works. If the workflow sends none for 32 days, the watcher's issue says so; treat the alert path as broken: check the server project's recent issues for `alert.kind:operational_alert_drill`, its "Operational alerts — email the owner (DEBT-505)" workflow, and `SENTRY_DSN`. |

## Practices

- Prefer small, structured context objects; keep messages human-readable.
- Do not log secrets/PII. `lib/logger.ts` redacts common sensitive fields, but treat that as defense-in-depth, not permission to log secrets.
- When adding new adapters, inject `logger` via constructor/deps instead of importing global singletons.
- Structured logs and Sentry complement each other. Use logs for request-local diagnosis; use Sentry for exception aggregation and client/server telemetry.
- Do not log the caller's text. Log its length or a fixed reason instead. A refusal a request could forge is a warning or a quiet failure, not an error. A `VALIDATION_ERROR` your own server raises, such as a changed offer, is logged at warn: never silenced, and not an error. Other failures stay errors (BUG-325).
- Log a failed webhook signature check at warn: anyone can send one. An invalid payload behind a valid signature stays an error.
- Next.js refuses some malformed server-action posts by throwing, and those errors can reach Sentry through `onRequestError`. Nothing filters them by Next's error code yet: none reached production Sentry in the 14 days to 2026-10-06, nor from then to 2026-10-21. If they appear and add noise, filter them in the server's `beforeSend` by Next's error code (BUG-325).

## Sentry flood or quota exhaustion

The browser needs its Sentry project's client key (DSN), so that key is public, as Sentry intends. Anyone can therefore post events to the browser project, without our server. Server events go to a separate server project, `addiction-boards-server`, whose key (`SENTRY_DSN`) no browser receives (DEBT-505). The plan is Sentry's Developer plan, with 5,000 errors a month. Per-key rate limits need a higher plan: Sentry ignored a cap set on the browser key through its API (BUG-325), and the key's `rateLimit` still reads back empty (2026-10-23). Spike protection is on, and limits the damage while you respond (BUG-325 item 5). A `tunnel` route through our server was rejected: Sentry offers it to get past ad blockers, not to stop abuse, and it would turn attack traffic into our own function invocations. The month's errors are shared by both projects, so a browser flood that uses them up also stops the [operational alerts](#operational-alerts) until the month resets: treat it as an alerting outage too.

If Sentry shows a sudden flood of garbage events, or the month's usage jumps:

1. In the project's inbound filters, block the source IP addresses.
2. In the flooded project, create a new client key: for the browser project set it as `NEXT_PUBLIC_SENTRY_DSN`, for the server project as `SENTRY_DSN` (sensitive), in Vercel. Redeploy, then revoke the old key. A flood in the server project means its key leaked.

This is a monitoring outage, not a data breach. Escalate to the [incident response procedure](../policies/security/incident-response-and-breach-notification.md) only if the events carry personal data.

