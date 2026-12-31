# DEBT-414: Trial Dates, Renewal Notices and Delivery Evidence

**Status:** Open — F19a before the first annual notice window, F21 tag check due 2027-01-12
**Priority:** P1
**Date:** 2026-06-10

---

> An engineering and evidence record by non-lawyers, not legal advice. The shipped decisions are in [ADR-027](../adr/adr-027-free-trial-renewal-consent-and-notices.md). The published texts are the [Terms](../policies/legal/terms-of-service.md) and the [Privacy Policy](../policies/legal/privacy-policy.md).

## Summary

Add the second annual notice and confirm one production report after the tagging change. The [owner checklist](../business/README.md) and [legal and tax brief](../business/legal-review.md) hold the outside work. The price freeze and engineering trigger are in Waiting.

## Evidence

- **Shipped, in production.** F01, F02, F03a and F03b, F04, F05, F06, F07's three parts (revalidation, the `accepted` status, the signed Resend webhook), F15a–c, F19b, F21 and F23. The 2026-09-16 copy and procedure fixes covered F08, F09, F11–F14, F16 and F18. The revised Privacy copy was verified in production on 2026-09-17.
- **F21, before its fix.** Dispatch claims the row, sends, and only then stores Resend's email ID (`execute`, then `persistOutcome`, in `src/application/use-cases/dispatch-renewal-notice-delivery.ts`). `recordProviderOutcome` found a row only by that ID (`src/adapters/repositories/drizzle-renewal-notice-delivery-repository.ts`), so it answered `'unknown'` to a report that arrived first. The controller discards that answer and the route answers 200, so Resend does not retry. When the send's response was lost, the ID was never stored, and no report on that email could match, however late it came.
- **F21, found on the branch.** After a wrong no-send confirmation, the first email's bounce could win while the second was in flight. The second bounce then got a 200 but its ID was forgotten. Requeue within 24 hours returned the second failed email as `accepted`. A refusal on the retry exposed the same loss in another order. The first email's bounce was ignored and an out-of-order delivery on that email canceled the retry. Both cases reproduced on Postgres. A constructed report with one notice's email ID and another's tag also changed both rows. No normal send was found that generates such a mismatch.
- **Resend's reports carry the tags** (checked 2026-12-22). Its pages for [`email.delivered`](https://resend.com/docs/webhooks/emails/delivered), `email.bounced`, `email.failed` and `email.suppressed` each show `data.tags` as an object of name to value, as the installed SDK types it (`BaseEmailEventData`, `resend` 6.43.0). A tag's name and value each take up to 256 ASCII letters, digits, underscores or dashes, so a row ID fits. The docs say nothing about the order of a report and the send's own response.
- **F07's webhook.** On 2026-10-24 the owner created the Resend webhook with the four events the controller maps, and set `RESEND_WEBHOOK_SECRET` for Production. An unsigned POST then answered 400, not 503. Read on 2026-12-22, with the owner's OK and in their signed-in browser, for the three emails in Resend's webhook log, all acknowledgments: the trial and the purchase of 2026-11-24 (19:57 and 20:18 UTC) and the trial of 2026-11-28 (02:30 UTC). The log shows one `email.delivered` for each, answered 200 on the first attempt, within about two seconds of the send. In the production database each notice reads `delivered` after one attempt.
- **Massachusetts.** [940 CMR 38.02–.05](https://www.mass.gov/doc/940-cmr-38-unfair-and-deceptive-fees/download) and the [Attorney General’s guidance, p. 8](https://www.mass.gov/doc/guidance-with-respect-to-unfair-and-deceptive-fees-2026123/download) (both read 2026-12-23) concern offers targeted to or resulting in a sale in Massachusetts. Section 38.03 includes subscriptions in “Product” but limits use to personal, family or household purposes. Professional exam preparation may fall outside it. Counsel assesses coverage in Q1.
  - For covered trials, § 38.05(1)(d)–(e) requires written calendar dates before acceptance for canceling and incurring the obligation. The text does not specify a time zone. Show one for clarity. The copy before F19b gave relative days.
  - For periods over 31 days, (4) requires written notice 5–30 calendar days before the cancellation deadline. Our 39-to-30-day schedule reaches that interval only at its edge.
  - Ruled out on 2026-10-07: Stripe's upcoming-renewal email as the notice. It goes to Stripe's unsynced copy of the address, and we cannot evidence its content or delivery (DEBT-511).

The full history is in git at `34d9aea0`: the implementation spec, the stage reviews, the 2026-09-16 review with its statute tables, and the remediation log.

## Impact

- **F21, before its fix.** A failure report that beat the email-ID write left a notice `accepted`. It counted as sent, so a reminder's missed-deadline alert never fired. An early delivery report was lost the same way, leaving the row `accepted` rather than `delivered`. That window is normally milliseconds, and no case has been seen. After a lost response it never closed: the notice sat in `outcome_unknown`, and an operator had to work out in Resend's dashboard what the dropped report had said. For a reminder that had in fact arrived, the missed-deadline alert was then false.
- **F07.** Delivery reports are proven in production. No real bounce, failure or suppression has been seen there, so those are proven only by tests.
- **Timing.** Before F19b, a buyer could accept without knowing the actual deadline. A renewal reminder arriving 39 days out misses the shorter window.

## Options

F19b's options and the choice are in [ADR-027](../adr/adr-027-free-trial-renewal-consent-and-notices.md#amendment--2026-12-24-the-trials-exact-end). For F19a keep the early notice and add a second one. Moving the early notice would sacrifice the other states’ windows in ADR-027.

For F21, the early failure report:
1. **Tag each send with its delivery row's ID** (decided 2026-10-06, kept 2026-11-15). Every report carries the send's tags, so the webhook can match one by its tag before the email ID is stored.
2. **A retryable webhook response** (rejected 2026-10-06). It still loses an early delivery report.
3. **A durable inbox of unmatched reports** (rejected 2026-10-06). It would store outcomes for unrelated mail.
4. **Accept the gap** (rejected 2026-11-15 by the reviewing session, at the owner's delegation). A suppression is decided without contacting the recipient's server, so its report can be the fastest. A crash between the send and the ID write is already covered: it ends in `outcome_unknown`, the daily job quarantines a claim stale for 15 minutes and raises its alert (`src/application/use-cases/send-due-renewal-notices.ts:200-221`). An early failure report is not covered.

## Resolution (decided)

### F19b · Trial dates in both consent dialogs

**Built 2026-12-24, released 2026-12-27: #1906, in #1912.** The owner authorized the merge and the release on 2026-12-26. Only the owner's explicit instruction permits merging a change to consent evidence (DEBT-478, ADR-027). On 2026-12-24 the owner agreed that a trial may run a little over eight days so that everyone gets seven full ones, and asked for the build. [ADR-027's 2026-12-24 amendment](../adr/adr-027-free-trial-renewal-consent-and-notices.md#amendment--2026-12-24-the-trials-exact-end) holds the decision, the design, the Stripe proof and what was rejected. R10, R11, R32 and R37 name the proving tests.

What this record asked for, and what differs from its earlier plan:
- **The simpler design was built.** The server signs the displayed offer and the form posts it back. There is no quote table, reuse token or versioned cache result. The pricing form no longer sends an idempotency key ([ADR-015](../adr/adr-015-idempotency-strategy.md)), so going back to an earlier page cannot lead to a checkout page that a later one closed.
- **The bound was validated first**, in Stripe test mode, before the design was relied on.
- **No migration.** The end and its text fit the existing consent and setup tables.
- **A changed secret** makes an open pricing page show its offer again. A card setup already open fails its check, so the [environment guide](../architecture/environments.md) says to change it when none is pending. Old keys are not kept.
- **A customer with a payment method on file and no subscription** cannot check out until support clears it: a trial is due, and Stripe would charge it. The app never puts a customer in that state, and each refusal is logged as an error.
- **Release.** One pull request ships the reader and the writer. Splitting them would protect only trials sold and then rolled back, and the [Stripe guide](../architecture/integrations/stripe.md#checkout-rules) says why not to roll back past it.
- **DEBT-552 was separate.** It covered paid offers and lost evidence, and closed on 2026-12-30. F19b alerts on its own trials only (`trial_consent_unusable`).
- **DEBT-530's Waiting trigger** was met when this merged, since it touches pricing and the text registry. Its scope is separate, so DEBT-553 carries it.

### F19a · Second annual notice

**Decided 2026-11-21 at the owner’s delegation regardless of coverage.** Ship before the first live annual renewal is 39 days away. Keep the existing `annual_reminder` and `renewal_notice` window. Add our own written notice about 25 calendar days before the cancellation deadline (the renewal instant). State the product, obligation, cancellation steps and both calendar dates. Confirm the channel under F19d. Use the account address decision in DEBT-511.

- Add a distinct `renewal_notice_kind` in a **migration**. The [scheduled unique index](../../db/schema.ts) uses kind, subscription, renewal instant, disclosure version and destination. `anniversary_reminder` serves monthly plans. Give the new kind its own disclosure version and due query. The annual query skips renewals with both early rows. Prove on Postgres that these still get exactly one later reminder, and that changing its version never repeats either early notice (ADR-027 decision 7). Keep old readers safe during rollout and rollback.
- Give this kind its own send-by constant beside `RENEWAL_NOTICE_MINIMUM_DAYS` in `src/application/shared/renewal-notice-schedule.ts` and its own missed-deadline alert. `dispatch-renewal-notice-delivery.ts` picks its checks from hard-coded lists of kinds. Leaving the new kind out skips the plan, cancellation and renewal-date checks. Adding it to the annual list applies the shared 30-day cutoff, which would refuse every 25-day notice. Test selection, content and channel, retries, pre-send revalidation, requeue and late reports across both windows. Cover calendar boundaries and changes of address. Prove the job still fits the [selection and dispatch limits](../../src/adapters/jobs/send-due-renewal-notices.ts) and the [route's time limit](../../app/api/cron/send-renewal-notices/route.ts) or adjust its bounds.

Before a group sale, include the [capacity check](../architecture/capacity.md#before-a-crowd) in that proof. The current job schedules two early messages per annual renewal. Test F19a with the later notice in its own window too. Where different groups' windows overlap, include all messages due together, monthly reminders, confirmations, backlog and retries. Test delayed or missed runs against each deadline. More email quota alone cannot enlarge the job's batch.

### F21 · Report before the send response

**Engineering: F21 (P4).** Option 1, built 2026-12-22 in the pull request that settled its design. ADR-027's decision 8 has the lasting rules. The reasons and limits:
- **One tag, the same on every attempt.** A tag per attempt would name the attempt, but it would change the request under the row's idempotency key, which every attempt shares (`getRenewalNoticeProviderIdempotencyKey`). For 24 hours Resend answers a key reused with a changed request with 409 `invalid_idempotent_request`, which the gateway treats as terminal, and its docs do not say whether a refused request holds its key.
- **The requeue audit tells a replaced send apart.** The row's tag also matches a send that a requeue replaced. Each new audit entry keeps the email ID the requeue cleared, so a late report on that email changes nothing. `requeue_audit` is JSON, so there is no migration.
- **One statement matches by email ID or by tag.** Looking by ID and then by tag would leave a gap for dispatch to store the ID between them, which is this defect again. In one, a report that meets dispatch's uncommitted write waits for it, and Postgres checks the row again as committed.
- **What a tagged report settles.** A stored email ID takes precedence over a conflicting tag. The tag can settle a previously claimed row with no stored email ID. After a requeue, a tagged failure that meets another email's outcome or a refusal adds its ID to `otherFailedProviderEventIds` in the latest audit entry. It leaves the outcome, any scheduled retry and the operator's evidence in place. Concurrent copies add that ID once. A requeue that would overwrite new evidence fails.
- **Replay.** A report on an ID in either audit field leaves the outcome alone. If Resend returns that ID to dispatch, the notice goes back to `terminal_failure` with an alert. An operator cannot confirm no send on a row with a stored email ID.
- **Limits and recovery.**
  - *Release and rollback.* An older untagged email still matches by stored ID. Without that ID its report cannot settle the row. A change of build can also change the request under a key still in use, resulting in a 409. An older webhook can acknowledge an early failure without recording it or alerting, and an older requeue can lose the email ID. The [requeue guide](../guides/operations/requeue-renewal-notice.md#rollback-and-recovery) covers the pause and reconciliation across versions.
  - *A wrong no-send confirmation.* A lost email's ID may be absent from the audit. Its failure can still stop a queued, processing or unknown notice and raise an alert. If dispatch then sees a different acceptance for that attempt, it keeps the failure, logs both IDs and alerts. The six-hour cooldown usually folds the second alert into the first. If the other email's failure report never reaches the app or lacks a usable tag and stored ID, its failure is unknown. A premature requeue can then replay that email as `accepted` without a new alert. Check all matching sends and wait from the latest acceptance as the guide directs. A local claim time cannot prove when the provider's key expires.
  - *A quota refusal.* Resend's `email.failed` page lists quota limits among its causes, and its docs do not say whether a refused request also sends that report. If one does and arrives before the refusal, the notice stops with an alert instead of retrying by itself.
- **Tests, red first.** One contract runs on the fake and on real Postgres (`tests/shared/renewal-notice-provider-report-contract.ts`). Postgres alone runs both orders of a report meeting dispatch or requeue and two concurrent copies of a second bounce. Dispatch, the gateway, the controller and the signed webhook route have their own.

- **F21's tag in production.** The owner, or a session with the owner's OK to read Resend's webhook log and that notice's row. By 2027-01-12, on the first email sent after F21's release: the next trial or sale. If none has gone out by then, the owner starts a no-card trial for it. Done when the report's `tags` hold the row's ID as `renewal_notice_delivery_id` and the row reads `delivered` or `terminal_failure`. F07's own check passed on 2026-12-22.

### Public routes

The rule is beside `PUBLIC_PAGE_POLICY` in `lib/public-routes.ts`. The policy generates `/privacy(.*)` and `/terms(.*)` in `PUBLIC_ROUTE_PATTERNS`. Both prefixes are public (accepted 2026-08-05). A new route under either must tighten the pattern or add a boundary test.

## Verification

- [x] F21 is built, with its red tests.
- [x] F21 is promoted to `main`: #1883, in #1890 on 2026-12-23.
- [x] F07: Resend's log shows a 200 for a real report, and its notice's row reads `delivered`. Read 2026-12-22 for three emails, as Evidence records.
- [ ] The first report on an email sent after F21's release carries the row's ID in its `tags`, and that notice's row is settled.
- [x] F19b is built, with the duration guarantee, dated evidence and both consent paths proven by tests and in Stripe test mode.
- [x] F19b is promoted to `main`: #1906, in #1912 on 2026-12-27. The [billing QA procedure](../guides/qa/billing-and-entitlement.md) passed on it first, with one trial end across the dialog, both agreements, their queued email texts, the app and Stripe.
- [ ] F19a ships with its migration and independent delivery and deadline tests.
- [x] The public route comment ships with a guard in `tests/public-route-policy.test.ts`.

## Related

- ADR-027 records the decisions. DEBT-511 and DEBT-502 cover verified addresses and identity.
- BUG-364 carried F22 (a canceled trial still offered “Add a card”). Both closed 2026-11-24 after the owner’s check.
- BUG-377 and DEBT-505 cover operational alerts. #1543 tracked the webhook and #1544 the Massachusetts decisions.
- [Support cancellation procedure](../policies/security/support-cancellation-procedure.md) and the [requeue guide](../guides/operations/requeue-renewal-notice.md).

Corrected 2026-12-30: F19a’s capacity check now covers group size, missed runs and overlapping delivery windows.

Corrected 2026-12-23: separated owner work, corrected Massachusetts scope and the time zone claim, and added F19b’s test plan. Corrected 2026-12-24 after review: named the owner’s trial-length decision, F19b’s simpler design and F19a’s dispatch trap. Earlier decisions and corrections remain in Git before #1897. F19b’s design and test plan are at `a52ee9962`.
