# DEBT-549: Billing Opens a General Portal for Cancellation

**Status:** Open — test the path from Billing and renewal emails before relying on it for direct cancellation
**Priority:** P2
**Date:** 2026-12-23

---

## Summary

Both kinds of renewal email send the learner to Billing. From there the only online route to cancellation goes through general management, the list of plans and a plan's page. The owner chose a direct action on Billing on 2026-12-28. [Q6](../business/legal-review.md) remains with counsel, including hosted steps, delay, same-site requirements and alternatives for someone who cannot sign in.

## Evidence

Checked on the December 28 dev baseline.

- `app/(app)/app/billing/page.tsx:172–179` renders a form only with a subscription. `billing-client.tsx:6–11` labels it “Manage in Stripe”. `lib/manage-billing/submit-manage-billing.ts` sends an unauthenticated submission to **sign-up** with Billing as its destination. That differs from a signed-out visit to a protected page.
- `src/adapters/controllers/billing-controller.ts:312–358` authenticates the user and caches keyed outcomes. `src/application/use-cases/create-portal-session.ts:24–51` looks up the customer and chooses the trial profile on a trial or absent subscription. `src/adapters/gateways/stripe/stripe-portal.ts:35–49` sends customer, configuration and return URL, with an optional request key. There is no `flow_data`. Both app profiles request period-end cancellation, no proration and reason collection. The trial profile disables payment-method updates (`stripe-portal-configurations.ts:47–66`).
- `src/application/use-cases/send-renewal-acknowledgment.ts:54–68` and `send-due-renewal-notices.ts:128–142` include the Billing URL and a support `mailto:` without a prefilled termination request. The [support procedure](../policies/security/support-cancellation-procedure.md) § 1 verifies mailbox control. Section 2 covers a locked-out learner, including the card and add-card completion date, hour and zone when there was no prior charge. Unresolved evidence goes to the owner.
- [Billing QA](../guides/qa/billing-and-entitlement.md) steps 15–17 and the observational TEST cases in `tests/e2e/stripe-hosted-portal-cancellation.spec.ts:175,224` cover the general portal, not a direct link. The cases check the stored period and immediate access after signed replay. They do not wait until expiry or prove the support procedure.
- [Stripe's deep links](https://docs.stripe.com/customer-management/portal-deep-links) take `flow_data.type = subscription_cancel` and `flow_data.subscription_cancel.subscription`. The profile sets when cancellation takes effect. See installed stripe-node 23.3.0, `cjs/resources/BillingPortal/Sessions.d.ts:255,288,339,367`, and [idempotency](https://docs.stripe.com/api/idempotent_requests). Different parameters under one key can fail.
- **Stripe TEST, 2026-12-28, API 2026-11-18.endive.** On isolated trial and active subscriptions the existing app profiles opened a cancellation flow with hosted confirmation. With cancellation scheduled, a fresh session request returned HTTP 400, invalid request without a specific error code, both for `cancel_at_period_end=true` and for `cancel_at` at period end with the flag false. The schedule remained. Test customers were removed. Do not parse Stripe's message or infer success from a 400.

## Impact

A learner has to find the right plan and cancellation control in general management. Creating a portal session alone neither schedules cancellation nor shows that the learner confirmed it.

## Options

1. Open Stripe's cancellation review directly from a separate Billing action.
2. Build in-app confirmation or a prefilled email. Both would change more of the approved path and remain outside this decision.

## Resolution (decided)

Option 1. Keep management, email, approved copy, trial card restrictions and access through period end. The existing links still go to Billing. Return there after sign-in. A GET never submits a cancellation.

- Bind the intent to a server action. Resolve the current external ID from the authenticated user's subscription repository. Check the live subscription against the customer, user and current local mapping, including a change during the read. Refuse missing, ended, stale, mismatched or already scheduled targets without choosing a different subscription. Use the existing cancellation normalization for both Stripe representations. Keep support and management reachable.
- Do not replay a general portal URL or skip current ownership checks via the result cache. Separate the Stripe request keys even on repeat submissions and keep the portal rate limit. Open the profile's hosted review. A signed update, not a return URL, establishes the change.
- The [owner checklist](../business/README.md#before-the-first-live-sale) retains the locked-out exercise and counsel's Q6 questions, including Colorado alongside the other jurisdictions in the brief. No legal determination here.

## Verification

- [ ] Check the two email links, signed-in and signed-out Billing with return after sign-in, keyboard access, mobile and desktop, repeat visits and GET safety. Confirm support remains available without completing the online flow.
- [ ] Refuse missing, stale, changed-owner and scheduled targets. Prove separate general and cancellation requests and keys. Exercise trial and paid direct review, reason and confirmation in Stripe TEST, retain Wallet and plan restrictions, and verify the intended subscription, period end, signed update, continued access and scheduled UI.
- [ ] Run Billing & Entitlement QA on the merged dev preview. Keep any owner-only steps explicit on the checklist.

## Related

ADR-027, R11, DEBT-414 F04 and F16, BUG-364.

Corrected 2026-12-23: distinguished the tested portal from manual support and recorded the owner’s trial verification decision.

Corrected 2026-12-28: recorded the direct-flow decision, sign-up fallback, both TEST refusals and limits of the prior hosted proof. Separated owner and counsel checks from engineering.
