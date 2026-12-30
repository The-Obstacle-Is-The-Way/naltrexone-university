# DEBT-552: A Checkout With Missing Consent Evidence Can Finish Without an Acknowledgment

**Status:** Resolved — fixed in #1921 and verified in production on 2026-12-30
**Priority:** P2
**Date:** 2026-12-23

---

## Summary

Before #1921, a buyer could have an active subscription without proof of the initial agreement or a queued copy, and nothing reported it. Each completion now ends in a recorded agreement or a named refusal, and a daily check reports current subscriptions with a gap. This was a code finding. No production occurrence, count or legal conclusion is claimed.

Corrected 2026-12-28: separated write refusals from transaction failures, dated trials from older offers, and missing webhooks from redelivery. After independent review, included the older acknowledgment gap and the write race on resend.

## Evidence

The audit found the following behavior before the fix.

- In `stripe-webhook-processor.ts` a signed subscription completion can yield a subscription update but no usable evidence. Only a trial sold with an exact end sets `unusableTrialConsent`. For other offers even an absent marker produces at most a warning about consent. Invalid signatures and failed subscription reads take separate error paths.
- `resolveCheckoutDisclosure` checks the amount, Terms version and hash, and cancellation method for dated trials. For paid and undated offers it selects only the text. A matching disclosure hash can accompany the wrong amount or Terms hash. Inline snapshots bypass the registry. The old hash test even supplies the monthly amount for an annual offer.
- `stripe-webhook-controller.ts` uses a fresh reading at the write fence. Only a kept update with consent queues the acknowledgment. A thrown consent or queue write rolls back. A write guard refusal can instead commit a processed event with neither row, including a late canceled subscription beside a current one. A competing entitled subscription can raise a duplicate alert. A missing local user is acknowledged separately. The initial read skips missing subscription user metadata and a foreign test owner. A change on the fresh read can instead fail processing.
- `checkout-success-sync.tsx`, other subscription events and reconciliation can store a subscription. Only the completion webhook writes its Checkout consent. The renewal job retries queued deliveries but never checks for missing consent. A setup consent also says `initial_offer`.
- `StripeWebhookAlreadyProcessed` repeats applicable cleanup, card-only invoice work and the dated-trial alert. It never retries the consent write. A fresh Stripe retrieve can already describe a later period. The consent repository rejects changed evidence under the same Session.
- [#741](https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/pull/741) saved consent before [#747](https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/pull/747) added acknowledgment queuing. An existing record alone cannot prove a delivery exists.

## Impact

Before the fix a warning could expire, and an absent delivery could not be requeued. A later deadline, a different offer or another account's receipt would make recovery worse.

## Options

- Rejected warning-only handling or an alert only in the webhook. Neither finds a completion that never reached it.
- Rejected a daily repair from today's copy or current billing period, replaying the whole subscription write, and overwriting a Session's evidence. None proves the original agreement.
- Rejected automatic billing or access changes. The owner and counsel decide the response to unrecoverable evidence on the [business checklist](../business/README.md).

## Resolution (decided)

1. Return verified evidence or an explicit refusal reason for each subscription completion. Check the signed event, buyer, customer, subscription, plan, frequency, currency, accepted checkbox, registered text and commercial terms together. Preserve historical inline evidence by exact match. The August 5 disclosure spanned the August 5, 8 and 9 Terms. September's versions used the August 9 Terms. Pin those historical pairs from `lib/pricing-data.ts` in Git. Change no offer or registered text.
2. Use the event's acceptance time. For a paid offer require the subscription item's period to start at the service start and contain acceptance. Refuse an unproven or later period even on first delivery. A later paid period still permits comparison of a recorded agreement against the signed fields. Without a usable event time leave other Checkout pages alone. For a trial use its verified original end, including after conversion. Keep the exact-end checks and require the historical seven-day trial to match Stripe's trial dates. Both require the trial to begin with service and contain acceptance.
3. Preserve subscription synchronization. Alert on unusable evidence for a stored completion, retaining the existing dated-trial signal. A refused competing completion without its own record needs operator review, including a late canceled or expired one. Never substitute the winning subscription or send to an unverified owner. Keep termination retention from observation time. Log each refusal privately, including those during alert cooldown. Alerts carry only kind and count.
4. In the daily renewal job scheduled for 09:00 UTC, count current subscriptions without a `stripe_checkout` / `initial_offer` record by Stripe subscription ID, even when the consent's user reference has been cleared. Include active, trialing, past-due, paused and unpaid rows with time left, even if canceling. Exclude pending initial payment and terminal rows. Allow one hour for delivery from `started_at`, falling back to `created_at` only for older null starts. A reused row keeps its old creation date and routine sync moves its update date. Separately report a Checkout agreement without any linked acknowledgment, regardless of destination or delivery status. Refer it to the owner without automatically sending. Report each gap again while it persists. Report a failed check separately and continue notices.
5. On a Stripe resend, verify the original completion afresh. Lock the event and the subscription writer, retry a stale observation, check local ownership and plan, and recover only an absent Session for the same stored subscription. Never rewrite the subscription on a processed event. Save consent and queue one acknowledgment atomically, then dispatch through the existing claim and retry path. Skip an existing Session on either path, even under a different event ID or after an email change. Report conflicting evidence. If the evidence or ownership cannot be established, give the operator an exception and the owner a private escalation path. Do not change billing.

## Verification

The [fix and test evidence](https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/pull/1921) cover local behavior.

- [x] Prove paid and trial offers on both plans, older versions and inline evidence, absent or inconsistent fields, a valid text hash with wrong amount, Terms or cancellation method, failed verification and an unproven original period.
- [x] On real Postgres prove correct persistence, out-of-order delivery, concurrent duplicates, rollback and retry after interruption, processed-event recovery exactly once, existing conflicting evidence and refusal after renewal. Check the recipient and no duplicate send.
- [x] On real Postgres cover a late canceled or expired completion rejected beside a different current subscription and redelivered, missing or foreign ownership, and retention on termination and deletion. Require one correct consent and acknowledgment or an operator-visible exception for each local completion.
- [x] Prove the daily query on real Postgres including a missing webhook, grace boundaries, a returning user, null starts, setup-only and retained evidence, and an existing consent without a delivery. Check failure isolation, identifier-free alerts, the recovery runbook and owner escalation.
- [x] After promotion, check the first scheduled production renewal job on the deployed revision. Follow the [operator guide](../architecture/observability.md#operational-alerts). Confirm `Checkout consent check completed` and route any exceptions privately to Ray. A failed or missing check stays open. Record the promotion and the outcome without identifiers or a production count. If promotion slips, revisit the date on 2027-01-03.

Billing & Entitlement QA passed on the merged dev preview on 2026-12-29, and #1924 promoted the fix that day. The first scheduled production job ran on the deployed revision on 2026-12-30. It logged `Checkout consent check completed` with no gaps, so there was nothing to escalate.

One clean run does not settle what happens when evidence cannot be recovered. That decision stays with the owner and counsel on the [business checklist](../business/README.md#before-the-first-live-sale).

## Related

[Q1](../business/legal-review.md), ADR-027 decisions 4–6, DEBT-414 F19b and F21, DEBT-501.
