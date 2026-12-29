# Requeue a Quarantined Renewal Notice

A renewal notice that the system will not send again by itself sits in `renewal_notice_deliveries` with one of two statuses:

- **`outcome_unknown`.** Resend's answer was ambiguous, or a claim was still unfinished after 15 minutes when a later run checked it. Both raise `renewal_notice_outcome_unknown`.
- **`terminal_failure`.** A provider refusal, bounce, send failure, suppression, corrupt payload or missing anniversary facts raises `renewal_notice_terminal_failure`. A late reminder raises `renewal_notice_send_by_cutoff_passed`. Intentional supersession does not alert: the old notice should no longer be sent.

Stale claims are checked only when the job runs. A late stall may therefore be discovered after the send-by cutoff; raising an alert does not guarantee time remains to recover.

The [alert runbook](../../architecture/observability.md#operational-alerts) leads here. `pnpm notice:requeue` runs `RequeueRenewalNoticeDeliveryUseCase`, preserving the operator, reason and prior status in the audit. An unknown outcome requires truthful confirmation that nothing was sent ([ADR-027](../../adr/adr-027-free-trial-renewal-consent-and-notices.md), decision 8). Never bypass this with SQL or a false confirmation. Requeue is an audited retry of the same notice, not a way to repair its immutable evidence or reconcile a previously accepted send.

## 1. Find and identify the notice

Alerts carry a count. Query the quarantined rows, for example in Neon's SQL editor. A row can leave this list after its alert. Find a missing one by the ID in the alert's log line: the row's `id`, or an email ID, which a requeue moves from `provider_event_id` into `requeue_audit`. With Observability Plus, [Vercel retains runtime logs](https://vercel.com/docs/logs/runtime#limits) for up to 30 days. Search at most 14 consecutive days at a time. Without Plus, Pro keeps one day. For a missing line or a stalled claim (count only), read the rows with a recent `updated_at`. `delivered` needs nothing more. For any other status, check the retry or requeue history. Confirm why a notice was superseded (steps 2 and 4). Confirm delivery of every notice still due.

```sql
SELECT * FROM (
  SELECT id, notice_kind, status, failure_class, failure_code, destination,
         provider_event_id, requeue_audit, attempt_count, last_attempt_at, applicable_at,
         CASE WHEN notice_kind IN ('annual_reminder', 'renewal_notice', 'anniversary_reminder')
              THEN applicable_at - interval '720 hours' END AS send_by -- 30 days, as dispatch counts them
  FROM renewal_notice_deliveries
  WHERE status IN ('outcome_unknown', 'terminal_failure')
) quarantined
ORDER BY CASE WHEN send_by > now() THEN 0 WHEN send_by IS NULL THEN 1 ELSE 2 END,
         send_by, last_attempt_at DESC NULLS LAST;
```

Open reminders come first, soonest cutoff first; then notices without a reminder cutoff; then expired reminders. Acknowledgments have no cutoff. `material_change` and `fee_change` also have no reminder cutoff, but nothing currently schedules them.

For the selected ID, record its `attempt_count` **before** checking the provider, and inspect its `payload_snapshot` and `provider_idempotency_key` as well. The command binds your evidence to that inspected attempt count. In [Resend's email details](https://resend.com/docs/dashboard/emails/manage-emails) and [API logs](https://resend.com/docs/dashboard/logs/introduction), match the recipient, subject and full stored content, using the exact key if the provider evidence exposes it. **Recipient and time alone are insufficient:** the annual job creates both an `annual_reminder` and a `renewal_notice` in the same run. One can succeed while the other is unknown. Inspect all matching requests and their linked emails, including earlier attempts and requeues. Do not use the dashboard's resend action; it bypasses the application's audit and revalidation.

On a quarantined row, `provider_event_id` identifies an email Resend reported as failed. A missing ID proves nothing about whether a send happened. Check the entire `requeue_audit` too. Each new entry keeps the email it replaced in `priorProviderEventId`. After a requeue, a tagged failure that cannot settle the row adds its ID to `otherFailedProviderEventIds` on the latest entry. A later report on any of these IDs leaves the outcome alone.

If the log names a failed email and a different accepted email, check both with Resend even if only one appears on the row. The accepted email may have no report yet. If either arrived, do not requeue. [Tell the owner](../../business/README.md#dated-and-recurring-checks) under DEBT-414 F07. If both failed, count step 2's wait from the **latest provider acceptance**. Read the row again just before acting.

## 2. Decide whether and when to retry

A retry uses the same destination, immutable content and idempotency key. [Resend retains keys for 24 hours](https://resend.com/docs/dashboard/emails/idempotency-keys); a repeat inside that window returns the earlier response without sending another email.

- **Check the deadline first.** Dispatch refuses a reminder after `send_by`, 30 days before renewal. First selection is at 39 days, leaving at most nine days to recover. The daily job is scheduled for 09:00 UTC with [per-minute precision on Pro](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) and a five-minute runtime limit. An on-time run can finish as late as 09:06. Requeue before 09:00 and allow extra time for a late start, failures or a backlog. [Vercel does not retry a failed invocation](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs). If the next scheduled run is too late, use the manual run in step 4 while time remains. After the cutoff, [escalate to the owner](../../business/README.md#dated-and-recurring-checks) (DEBT-414 F07). Requeue cannot extend the deadline.
- **For `outcome_unknown`, establish that this notice was not sent.** Check the exact notice identified in step 1. A missing dashboard result alone, especially just after a timeout, is insufficient. The gateway's ten-second timeout does not cancel the provider request. Resolve incomplete evidence with Resend before asserting `--confirmed-no-send`. Once no send is confirmed, requeue promptly. If you find an unreplaced send, leave the flag off even if the email failed. For a tagged email, [replay the report](https://resend.com/docs/webhooks/retries-and-replays) if the webhook log shows it but the row has not moved. An untagged email with no stored email ID cannot be matched. Leave it quarantined and [escalate to the owner](../../business/README.md#dated-and-recurring-checks) under DEBT-414 F07.
- **Let the latest accepted, failed email's idempotency window expire before requeue.** Use Resend's timestamp for the accepted request. `last_attempt_at` is the application's claim time and can describe a later local refusal. Wait beyond 24 hours, allowing for timestamp precision. A 25-hour margin from the provider timestamp is conservative. Only then requeue, because any daily or manual run can select a queued row. If that margin would consume the last opportunity, verify the exact expiry with Resend and use the manual run after expiry and before the cutoff. Inside the window Resend returns the earlier email and sends nothing. When its ID is in the audit, dispatch records `terminal_failure` with `idempotent_replay_of_failed_send` and alerts.
- **Fix an actionable terminal cause first.** An invalid API key or sender configuration can be corrected before retry. A bounced or suppressed mailbox must be made deliverable; retrying the same address does not fix it. `payload_integrity_failure` cannot be fixed by requeue, because the evidence is immutable: escalate to the owner without editing it in SQL.
- **A changed address or superseded notice:** do not requeue an obsolete scheduled row. Dispatch refuses it again as `notice_superseded` (for example, `destination_changed`). While the window remains open, the daily or manual job can queue a replacement for the new account address. An acknowledgment is never revalidated and would still go to its stored old address; a new-address acknowledgment needs the owner. Missing anniversary facts raise an alert and need correction under DEBT-501 before an anniversary reminder can pass revalidation.

## 3. Requeue it

Set `RENEWAL_NOTICE_OPERATOR` to your name or email. Use an explicit `DATABASE_URL`; a remote target also requires the exact `DB_TARGET_ACK` JSON named by its first refusal, as in [Promote to Production](../release/promote-to-production.md). Replace the quoted placeholders with the values from your inspection and target check.

```bash
RENEWAL_NOTICE_OPERATOR="you@example.com" DATABASE_URL="<production url>" DB_TARGET_ACK='<from the first refusal>' \
  pnpm --silent notice:requeue --delivery-id "<id>" --expected-attempt-count "<inspected-attempt-count>" --reason "<what you checked and why>" --confirmed-no-send
```

Omit `--confirmed-no-send` for a terminal failure unless you have confirmed no send; its audit then records `false`. The command refuses the flag for a row with a `provider_event_id`, which was sent. Put arguments directly after the script name: pnpm 11 passes a `--` separator through, which this parser refuses. Keep personal information out of the reason where possible; the command prints the audit text you supply.

The redacted database target goes to stderr. Stdout names the row, its `queued` status and the latest audit entry. The command refuses a nonexistent ID, a row outside the two quarantine statuses or an attempt count that changed since inspection. It also checks that the status, email ID and audit still match its own read when it writes. On conflict repeat the row and provider checks. Never just copy a newer count into the old command. Older audit entries can lack `priorAttemptCount` or `priorProviderEventId`. The command queues a retry without sending email.

## 4. Run dispatch and confirm delivery

If the next daily run fits the deadline, confirm it ran and inspect the row after it completes. For either manual method, coordinate with other operators and rule out overlap. Normally keep 08:55–10:05 UTC clear. This leaves five minutes for a manual run to finish before 09:00 and allows for a delayed start and time to identify the scheduled run's result.

If waiting until 10:05 would miss the cutoff, first confirm the scheduled run has finished and identify its result. Check that no other run is in progress. Recheck the row and the provider evidence in steps 1 and 2, including expiry of any failed send's key. If the row is still due and there is time to dispatch, run the job manually and confirm delivery below. If timing, overlap or the outcome is uncertain, [escalate to the owner](../../business/README.md#dated-and-recurring-checks) immediately (DEBT-414 F07). Never attribute an ambiguous request to a manual invocation.

For an urgent recovery with the secret, the authenticated POST invokes the same production job:

```bash
curl --fail-with-body --silent --show-error --request POST \
  --header "Authorization: Bearer ${CRON_SECRET:?}" \
  https://addictionboards.com/api/cron/send-renewal-notices
```

Use the production cron secret. **This runs the whole job**, including other due notices and its normal maintenance, not just your row. The route permits five requests per minute; honor `Retry-After` on a 429. A non-2xx response needs investigation. A successful response reports `selected`, `dispatchFailures`, `queueFailures` and `staleUnknown`; none proves this particular row was sent. The job selects at most 80 due deliveries per run, so a backlog may require another admitted run while time remains. Do not blindly retry a request that timed out: inspect the row and provider evidence first.

Production's `CRON_SECRET` is a Sensitive variable, and the Vercel dashboard shows no value to copy (2026-11-23). Without the value, `vercel crons run /api/cron/send-renewal-notices` asks Vercel to run the same job with the secret. It prints the invocation time without a response body. DEBT-505's last check ran the job this way.

1. Find the run's request with `vercel logs requests --environment production --since <the invocation time> --json --limit 10000 --query 'requestPath:/api/cron/send-renewal-notices'`; without `--json` the table omits the user agent. Records come newest first. Match the first `vercel-cron/1.0` request after the invocation time only if you can rule out the scheduled run and other operators. They use the same agent. Treat an ambiguous match as unconfirmed. The request record may appear only when the run ends, up to five minutes after it starts. Repeat the query without invoking the job again.
2. Check `httpStatus` and use that request's `requestId` to read its lines promptly (retention in step 1) with `vercel logs --environment production --since <the invocation time> --json --limit 10000 --query 'requestId:"<its requestId>"'`. The limit, the CLI's maximum, keeps a run's lines on one page; the default stops at 100, and a run can log a line for each notice that fails. Each read ends with a summary line, which must show `pagination.hasMore: false` and empty `excludedIntervals`. Otherwise the read is incomplete: narrow the window with `--until` for more records, and treat a gap as an unread run. A line can show up some seconds after its request record, so read again a minute later before relying on the result. Vercel labels the app's lines `info`, warnings included, so do not filter by level. Read every line, even under a 200. The job logs some failures, such as `Monthly anniversary selection failed`, and carries on.
3. A healthy run may write no line at all. Verify the log path by sending a request without the secret. Expect 401 and an `Unauthorized cron request` warning. Find its record by path and status and confirm its `requestId` query returns that line. Even then, silence cannot prove success. A dispatch that throws increments `dispatchFailures` without a line and `vercel crons run` cannot show that count. Check the row and Resend below either way.

For example, a failed accepted send on Monday at 09:30 UTC, with a Wednesday 08:00 cutoff, reaches the conservative 25-hour margin on Tuesday at 10:30. Requeue and a manual run on Tuesday can recover it; waiting for Wednesday's cron cannot.

Dispatch checks the notice again, even after requeue. If `failure_class` is `notice_superseded`, check `failure_code` against the current subscription and account. For `anniversary_unknown`, resolve the missing facts as in step 2. If the notice is obsolete, record why and stop following that row. Do not requeue it or wait for its delivery. If a replacement is due, find its own row and confirm delivery separately. Escalate a missing or overdue replacement under DEBT-414 F07.

For a notice still due, compare the row with Resend’s delivery history.

- The row should become `accepted`, then `delivered` when its report arrives. Inspect the email for its new `provider_event_id` and verify actual delivery.
- An email created after requeue is the new send. A recorded failure returns the row to `terminal_failure` and alerts; restart at step 1 after fixing the cause.
- An email created before requeue is a replay. Nothing new was sent. If the ID appears in either audit field, dispatch fails the attempt and alerts. An ID can be missing because of an incorrect no-send confirmation, a missing report on a second accepted email or an older audit entry. If the row reads `accepted`, replay the report for the stored email ID and verify the resulting status. The deadline checks count acceptance as sent. [Escalate an unresolved or missed notice](../../business/README.md#dated-and-recurring-checks) to the owner under DEBT-414 F07.

Resend's delivery reports work in production: on 2026-12-22 its webhook log showed a 200 for the reports on three real emails, and their rows read `delivered` (DEBT-414 F07). No real bounce has been seen there yet. A 200 alone is not enough: the endpoint also answers 200 to a report that matches no notice.

## Rollback and recovery

Do not switch to a build from before F21: it is also from before #1906, which the [rollback list](../release/promote-to-production.md#keyed-action-output-compatibility) rules out. If one serves traffic anyway, stop manual requeues. The old webhook ignores tags and can answer 200 to a bounce before dispatch stores the email ID. The old requeue command clears IDs without saving them, and the old dispatcher cannot recognize a replay from the audit.

If an older build serves traffic, record the interval. Include sends in flight at either boundary, queued retries and any requeues already made with the old command. Check each against Resend, including `accepted` rows and reports answered 200. On a return to the current build, replay missed reports that match a stored email ID or a verified notice tag. An older requeue may have cleared a tagged ID without recording it. In that case do not replay the replaced email against a new attempt. Escalate ambiguous matches and missing evidence to the owner before resuming requeues. A changed request under the same key can also return `invalid_idempotent_request` in either direction. Check the previous acceptance and follow step 2.
