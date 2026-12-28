# DEBT-511: Legal Notices Go to a Stored Email That Clerk May Have Changed

**Status:** Open — refresh before queuing (option B) after DEBT-502 items 3 and 2, ship 39 days before the first qualifying renewal, owner’s count due 2027-02-12
**Priority:** P2
**Date:** 2026-10-07

---

## Summary

The legally required renewal notices and the renewal acknowledgment go to our stored copy of the user's email. No send asks Clerk, the source of truth. A change reaches the stored copy only through Clerk's `user.updated` webhook, when the user next starts a checkout or trial card setup, which refresh it from Clerk, or through BUG-284's stale-owner resolver. Clerk documents that webhook deliveries are not guaranteed.

So an annual subscriber who changed their address, and has not started a checkout or trial card setup since, can be sent a legal notice at an old address. That address may now belong to someone else.

Stripe's own renewal emails go to a third copy of the address, which is never synced and which the customer can edit in Stripe's portal.

DEBT-503 item 1 (released 2026-10-08) widened the gap slightly. It stopped refreshing the email on every signed-in page, so active users also depend on the webhook between checkouts.

## Evidence

- **Scheduled notices** (annual, renewal, and the monthly plan's anniversary):
  - The 09:00 UTC cron reads `users.email` when it queues a notice (`src/adapters/jobs/send-due-renewal-notices.ts:90`, `:215`).
  - It snapshots that address into `renewal_notice_deliveries.destination` and the payload (`src/application/use-cases/send-due-renewal-notices.ts`).
  - At send time, dispatch re-reads `users.email` and supersedes a notice whose address changed (`dispatch-renewal-notice-delivery.ts:194`, `destination_changed`). That is still our copy, not Clerk's.
- **The acknowledgment** is queued from `users.email` inside the Stripe webhook's transaction, and always sent, without a recheck (`stripe-webhook-controller.ts:108-133`; `dispatch-renewal-notice-delivery.ts:137-139`). Both of its call sites, trial card setup (`:448`) and checkout (`:692`), complete a Stripe session whose creation refreshed the address from Clerk (`billing-controller.ts:161`, called at `:186` and `:236`).
- **Address choice.** F07 uses the account’s current email. Counsel must assess reliance on it and channel choice under [F19d](../business/legal-review.md#massachusetts-notices).
- **How the stored copy changes,** since DEBT-503 item 1. Before it, every signed-in request's `currentUser()` upsert also wrote it.
  - The `user.updated` webhook: Svix-verified, recorded on failure and reprocessed on redelivery (`clerk-webhook-controller.ts`).
  - The refresh when the user starts a checkout or trial card setup, through `ensureClerkUser` (`src/adapters/gateways/clerk-user-provisioner.ts:296`).
  - Provisioning, and BUG-284's stale-owner resolver.
  We have no replay of our own. Both email selectors take the primary address, or else the first, without checking verification; DEBT-502 item 3 owns "verified only".
- **What Clerk and Svix guarantee.**
  - Clerk: webhooks are not for synchronous flows, may be duplicated or out of order, and "deliveries are not guaranteed". When order matters, read current state from the Backend API ([overview](https://clerk.com/docs/guides/development/webhooks/overview), [syncing](https://clerk.com/docs/guides/development/webhooks/syncing)).
  - Svix retries for about 27 hours (immediately, then 5 s, 5 m, 30 m, 2 h, 5 h, 10 h, 10 h), and disables an endpoint that keeps failing for 5 days ([retries](https://docs.svix.com/retries)). After that, only a manual replay from the Clerk Dashboard recovers an event.
- **Stripe's copy.**
  - Set once, at `customers.create` (`stripe-customers.ts`), and never updated. There is no `customer.updated` handling.
  - The billing portal lets the customer edit it (`stripe-portal-configurations.ts:29`).
  - Stripe’s upcoming-renewal email uses this editable address. The decision on 2026-10-07 ruled it out for DEBT-414 F19a (item 4).
- **Queue mechanics.**
  - **No second queuing.** The job's already-queued check ignores status and matches the destination to `users.email` (`send-due-renewal-notices.ts:121`, `:144`), and the scheduled unique index includes the destination (`db/schema.ts`). So a notice superseded while the stored address is unchanged is never queued again, while a changed stored address is queued afresh.
  - **Few runs.** The inclusive window from renewal minus 39 days to renewal minus 30 days normally contains nine daily starts. Even with [per-minute precision on Pro](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing), it can contain eight or ten if the endpoints fall inside the scheduled minute and starts on those two dates both miss or both fall inside the window. Delays, missed invocations and a full queue can leave fewer chances. Dispatch refuses a reminder past its send-by cutoff (`renewalNoticeSendByCutoff`, `src/application/shared/renewal-notice-schedule.ts:8`).
  - **The email write can be refused.** The upsert's `updated_at` guard keeps the stored address when its observation is not older than the incoming one (`drizzle-user-repository.ts:190`).
- **Cost.** Clerk's Backend API allows 1,000 requests per 10 seconds in production. One lookup per due subscriber per run is well under that, off the request path.

## Impact

- **A stale address** can miss a legally required notice.
- **A reassigned address** can disclose the subscription to another person.
- **No one is told.** A misdirected notice is silent.
- **Timing.** Ship 39 days before the earliest real annual renewal or monthly renewal that extends service beyond twelve months. Use `nextAnniversaryRenewalAt`. The [Jan 15 trial example](../../src/domain/services/subscription-anniversary.test.ts) has a Jan 22 billing anchor and a Dec 22 renewal. Its deadline is Nov 13. The acknowledgment uses the address refreshed at Checkout. The portal email change can ship earlier (AUDIT-015). Relying on Stripe receipts would require settling the address issue before the first live monthly charge.

## Options

1. **Webhook only, plus checkout's refresh.** Rejected: Clerk documents that deliveries are not guaranteed.
2. **A session-token email claim.** Rejected: it never reaches the inactive annual subscriber who matters here; its address is not guaranteed verified; it cannot be ordered against webhook updates; and it puts the email in a cookie page JavaScript can read.
3. **Option A: a new lookup port, rechecked at queue and send time, with a 7-day confirmation rule and a daily reconcile.** Decided 2026-10-08; replaced on 2026-11-15 by the owner's choice of option B. Its design is in git at 34d9aea0.
4. **Option B: refresh the stored address from Clerk before queuing** (decided).

## Resolution (decided)

**Option B, the owner, 2026-11-15.** Before queuing a notice, the renewal job refreshes the user's email from Clerk through `ensureClerkUser`. If the refresh fails, it holds the notice and alerts; on the last eligible run it sends to the stored address and alerts. The webhook stays the everyday update path. No new port, migration or job.

1. **One shared refresh.** Move the billing refresh (`ClerkAuthGateway.refreshFromClerk` and `provisionFromClerk`, `src/adapters/gateways/clerk-auth-gateway.ts:79-137`: tombstone check, Clerk lookup with retry, email selection, `ensureClerkUser` with the deadlock retry) into one exported function beside `ensureClerkUser` in `clerk-user-provisioner.ts`. The gateway calls it unchanged. With DEBT-502 items 3 and 2 it takes only a verified primary address and writes under the tombstone lock.
2. **The renewal job refreshes, then runs as today** (`src/adapters/jobs/send-due-renewal-notices.ts`, wired in `app/api/cron/send-renewal-notices/route.ts:40` with the container's `getClerkUserById`, which alerts on Clerk's 429).
   - **Refresh first.** Before `sendDueRenewalNotices.execute` (`:463`), refresh once each user the run may send to. The refresh reads the candidates the due reads (`:86-92`, `:210-217`, which also return the Clerk ID) and `findDue` select, in order of their notices' send-by cutoffs, so those on their last eligible run are asked first. It pages past the users it holds until it has refreshed as many as those reads take, or reaches a per-run limit, sized so the limit times Clerk's per-call timeout fits beside the Resend bound in the run's 300 seconds, asserted as `send-due-renewal-notices.test.ts` asserts Resend's 70% share. The refresh's Stripe pushes (item 4) wait until after `sendDueRenewalNotices.execute`, so they take none of the notices' time; one the run's 300 seconds do not reach leaves Stripe's copy stale until the next write or refresh, as item 4 accepts for a failed sync. Acknowledgments stay off the refresh (step 3), so neither this nor the hold below applies to them.
   - **Then the job runs unchanged, on refreshed users.** A user is held when the refresh failed (Clerk unavailable, a 404 or tombstone, no verified primary, an ownership conflict, or the guard keeping the old address) or fell past the limit. The due reads and `findDue` take only users this run refreshed, and last-run notices (below); `findDue` also takes acknowledgments, which after the webhook's one attempt only it dispatches (`src/application/use-cases/send-due-renewal-notices.ts:274`). A user the refresh never read, because the reads were full, waits for a later run unalerted. Because the reads follow the refresh, every notice queues to the refreshed address, except a held user's last-run notice, which goes to the stored address unless Clerk no longer has the account (below). A retry whose address changed is superseded as `destination_changed` at dispatch (`src/application/use-cases/dispatch-renewal-notice-delivery.ts:194`), and its replacement is a due notice like any other. A run takes up to 40 due annual subscriptions by renewal date, each queuing whichever of its two notices it lacks, and up to 40 due monthly ones, each queuing its yearly reminder (`src/adapters/jobs/send-due-renewal-notices.ts:45`, `:438`, `:460`). So the replacement is queued in the same run when its subscription is among them, and on a later run otherwise. It goes unsent if 40 renewals of its plan ordered ahead of it still fill the run on its last eligible run, the job's 40-subscription limit. A notice queued on its last eligible run, a replacement included, also goes unsent if dispatch reaches its limit first: each run dispatches at most 80 queued or retry-due notices, oldest first (`src/adapters/repositories/drizzle-renewal-notice-delivery-repository.ts:112-133`, `src/adapters/jobs/send-due-renewal-notices.ts:46`). The deadline alerts report either, except a notice whose kind was already accepted or delivered for that renewal at an earlier address or under an earlier disclosure version, which they count as sent (`:277-279`, `:725`). The annual alert still fires past 40 missed renewals, but its count and logged IDs stop at the 40 earliest (`:323-327`), so a missed renewal past the 40th is named only once earlier ones renew or are sent, and never if it renews with them. The owner accepted the 40-subscription limit for a replacement on 2026-11-20, and the dispatch limit on 2026-11-21. Because held users are skipped in both the refresh's paging and the reads, they cannot crowd later subscriptions out of the 40-subscription limit (`:45`), except with last-run notices, which are not held (below) and fill it as the 2026-11-18 acceptance describes. Each held user raises an operational alert through DEBT-505's path (a kind in `src/application/ports/operational-alerts.ts`, with its runbook row in `docs/architecture/observability.md`), and the next run tries again.
   - **Treat a cutoff under 27 hours away as the last opportunity.** Two on-time 09:00 UTC starts are less than 24 hours and one minute apart. Keep the 27-hour rule to allow the next run its five minutes plus nearly three hours for delays. A missed run can still exceed that margin. Send to the stored address with a second alert kind so the owner can check it. The exception is an account Clerk no longer has: a 404 this run, or a tombstone, which is a local check that needs no Clerk call, so it applies even past the refresh limit. It stays held and alerted, because a missed `user.deleted` leaves a live subscription to cancel through DEBT-502 item 2's repair, not an address to write to. The owner confirmed this exception to the last-run rule on 2026-11-18: canceling the subscription is the remedy, and an alert left unacted on means a charge without the notice.
   - **Accepted.** An address changed in Clerk after this run's refresh, with its `user.updated` missed, still gets a notice queued in the same run, a window of seconds; option A's send-time recheck, which the owner replaced, would have caught it. Where Clerk could not be asked (down, or the limit spent), the owner's option B rule applies and the notice goes to the stored address, so a deleted account whose `user.deleted` and 404 were both missed can still get one.
   - **Accepted by the owner, 2026-11-18.** The job's 40-subscription limit predates this record, so more than 40 subscriptions of one plan whose last-run notices share one cutoff, with Clerk refusing through the whole window, would leave the rest unsent, which `renewal_notice_deadline_missed` or `anniversary_reminder_deadline_missed` reports; the annual alert's count and logged IDs stop at the 40 earliest renewals (`send-due-renewal-notices.ts:323-327`), though it still fires. Revisit if 40 or more renewals of one plan could ever fall on one day.
   - Logs and alerts carry IDs and a reason only, never an address, with Clerk errors passed through `projectSafeErrorDiagnostics`.
   - Red first in `src/adapters/jobs/send-due-renewal-notices.test.ts`, with a stubbed Clerk lookup: a match; a change; each refusal held and alerted, a retry included; a spent refresh limit; the last-run send to the stored address, with its alert; a deleted account still held on its last run; and the Stripe pushes run after dispatch. Then `tests/integration/send-renewal-notices-job.integration.test.ts`: a changed address queued and sent to it in the same run; a retry whose address changed, replaced in the same run; one behind 40 earlier due subscriptions of its plan, superseded that run and replaced on the next; 41 due subscriptions with the first 40 held and none on its last eligible run, the 41st queued; a held notice queued on a later run once Clerk confirms; and a queued and a retry-due acknowledgment, each dispatched though the run did not refresh its user.
3. **The acknowledgment stays off the refresh.** It is queued inside the Stripe webhook's transaction, sent after commit, and its errors cannot fail Stripe's webhook. Both call sites follow a session whose creation refreshed the address (Evidence).
   - **Residual, accepted.** The webhook can run well after the session: Stripe retries a failed event for up to 3 days, and an operator can resend one within 30 days (`docs/architecture/integrations/stripe.md:256-257`); unresolved events are kept until then (`stripe-webhook-controller.ts:98-100`). The upsert's guard can also have kept the old address at session creation. So an address changed in that gap, with its `user.updated` missed, gets the acknowledgment at the old one.
   - **Why accepted.** A late delivery needs our webhook to have failed first, and the address was refreshed from Clerk when the session was created. A refresh here would put a Clerk call inside, or after, the webhook's transaction and rewrite a queued row that is immutable by design, for that rare case.
4. **Stripe's copy follows Clerk, and is never a legal channel.**
   - **One writable source.** Clerk's verified address is the only one the user maintains. Every write of it, through provisioning, the billing refresh, the webhook and the renewal job's refresh, pushes it to the Stripe customer, after the write commits, sending the stored address as it then reads. Once Stripe accepts it, the push reads the stored address again and, if it changed, pushes again, at most three times. So when an older push lands after a newer one, the older push's own re-read corrects Stripe. A push that fails, or whose last re-read still differs after three attempts, is a failed sync: it is logged, and Stripe stays stale until the next write or refresh; a stale Stripe copy affects only receipts and invoices. `email` leaves the portal's allowed updates, so receipts and invoices track the account address instead of the sign-up address.
   - **No legal reliance.** Stripe mail uses an editable, unsynced address. We do not control its content or have per-delivery evidence. DEBT-414 F19a requires our own reminder, about 25 days before the cancellation deadline, with a send-by limit and missed-deadline alert. The [F19c receipt decision](../business/README.md#before-the-first-live-sale) stays with the owner and counsel, who weigh these address, content and delivery gaps before any reliance on Stripe.
   - The owner may instead choose a separate billing contact; that is a product decision.
5. **The daily reconcile is declined** (the owner, 2026-11-15). The refresh before queuing covers the notices; a row left by a missed `user.deleted` stays DEBT-502 item 2's operator command.
6. **Order.** DEBT-502 items 3 and 2 first: the refresh must take only a verified address and must not race a deletion. Ownership conflicts need no prerequisite: until DEBT-502 item 1 automates the repair, the owner replays the stale owner's `user.updated` from the Clerk Dashboard ([runbook](../architecture/environments.md#a-missed-clerk-webhook-leaves-a-stale-email-or-a-deleted-users-row)), which moves that owner's address, and the held notice goes out on the next run. Once DEBT-502 item 3 ships, that replay moves the address only when the stale owner's Clerk primary is verified. Otherwise the stale owner verifies it first and the owner then replays. Until then the notice stays held and its alert repeats each run, which no automatic repair covers before DEBT-502 item 1.

**Done when** the job tests and the integration test above pass, the billing refresh's tests (`clerk-auth-gateway-session.test.ts`, `billing-controller-current-email.test.ts`) pass unchanged on the shared function, and item 4 ships.

## Verification

- [ ] The job's unit and integration tests above pass.
- [ ] DEBT-502 items 3 and 2 have shipped.
- [ ] Clerk's address reaches the Stripe customer on every write, an older push landing after a newer one ends with Stripe holding the stored address, a push that fails or exhausts its three attempts is logged as a failed sync and corrected by the next write, and the portal no longer offers an email edit.
- [x] DEBT-414 F19a no longer relies on Stripe's emails (2026-10-07: its Stripe path is recorded as closed).
- [ ] Date the engineering work from the owner’s [read-only count](../business/README.md#dated-and-recurring-checks), excluding the refunded DEBT-501 item 7 purchase. With none, set the next count within 90 days. Otherwise set the earliest ship-by date above as the status due date once under 90 days away. Until then set a count date within 90 days and in time to meet the deadline. Keep both lists current. The owner requested the weekly job’s reminder on 2026-11-16.

## Related

- DEBT-502: the identity work this builds on, and verified-only addresses (item 3).
- DEBT-505: the alert path a held notice uses.
- DEBT-414 F07 and F19a, and the [notice questions](../business/legal-review.md#massachusetts-notices).

Corrected 2026-11-17: step 2 now refreshes every user a run may send to, then runs the job unchanged with held users skipped. That one rule replaces the case-by-case additions from this review's CodeRabbit rounds; no decision changed.

Corrected 2026-11-15: the 2026-10-08 design (a lookup port, send-time rechecks, the 7-day rule and a daily reconcile) is replaced by option B, the owner's choice, and the reconcile is declined; the Resolution is rewritten as builder steps; the acknowledgment stays as it is, with its late-delivery residual accepted; the deadline counts real subscriptions only, not DEBT-501 item 7's refunded purchase; the verified-only item became a prerequisite (DEBT-502 item 3), so Stripe's copy is now item 4; DEBT-503 item 1 is released; evidence lines gained their line numbers.

Corrected 2026-11-19: a changed-address retry's replacement is queued in the same run only when the 40-row read reaches it; otherwise on a later run.

Corrected 2026-11-21: the owner accepted that a changed-address replacement left behind 40 earlier due subscriptions on its last eligible run goes unsent (2026-11-20), and that a last-run notice behind dispatch's 80-notice limit does too (2026-11-21); the deadline alerts report both, except a kind already sent for that renewal to an earlier address or under an earlier version, which they count as sent, and the 2026-11-18 acceptance had covered neither (#1704 and #1716 reviews). The job's limit counts subscriptions, not notices, so the 2026-11-18 acceptance is restated in subscriptions, and its revisit trigger now names monthly renewals, which the same limit covers. Held users' last-run notices are not skipped, so they can fill the limit. The annual alert names at most 40 missed renewals.

Corrected 2026-11-22: `findDue` still takes acknowledgments, which stay off the refresh and which after the webhook's one attempt only it dispatches, with an integration test (#1716 review).

Corrected 2026-12-23: clarified the monthly renewal deadline, the F19a decision and the evidence required before using Stripe receipts.

Corrected 2026-12-28: rechecked daily opportunities and the proposed 27-hour buffer on Pro (DEBT-512). The owner’s missing-account exception and size limits still apply.
