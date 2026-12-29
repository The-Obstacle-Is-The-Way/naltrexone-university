# DEBT-549: Billing Opens a General Portal for Cancellation

**Status:** Resolved — fixed in #1920 and verified on the dev preview on 2026-12-29
**Priority:** P2
**Date:** 2026-12-23

---

## Summary

Both kinds of renewal email send the learner to Billing. Before #1920, a learner had to open general management, find the right plan and open its page to cancel. Billing now opens Stripe’s cancellation review directly. The owner chose a direct action on Billing on 2026-12-28. [Q6](../business/legal-review.md) remains with counsel, including hosted steps, delay, same-site requirements and alternatives for someone who cannot sign in.

## Evidence

Checked on the December 28 dev baseline.

- `app/(app)/app/billing/page.tsx:172–179` renders a form only with a subscription. `billing-client.tsx:6–11` labels it “Manage in Stripe”. `lib/manage-billing/submit-manage-billing.ts` sends an unauthenticated submission to **sign-up** with Billing as its destination. A signed-out GET goes to sign-in. After sign-in, the app layout sends non-entitled users to Pricing (`app/(app)/app/layout.tsx:67–75,286–287`). Active, trial and past-due subscriptions grant access only during a current period (`src/domain/services/entitlement.ts:14–20`).
- `src/adapters/controllers/billing-controller.ts:312–358` authenticates the user and caches keyed outcomes. `src/application/use-cases/create-portal-session.ts:24–51` looks up the customer and chooses the trial profile on a trial or absent subscription. `src/adapters/gateways/stripe/stripe-portal.ts:35–49` sends customer, configuration and return URL, with an optional request key. There is no `flow_data`. Both app profiles request period-end cancellation, no proration and reason collection. The trial profile disables payment-method updates (`stripe-portal-configurations.ts:47–66`). Reuse checks the profile, version and paid card configuration, without rechecking cancellation mode or the trial card restriction (`:74–89`). The December 28 read found one active TEST configuration of this version for each profile. Both matched the settings above.
- `src/application/use-cases/send-renewal-acknowledgment.ts:54–68` and `send-due-renewal-notices.ts:128–142` include the Billing URL and a support `mailto:` without a prefilled termination request. The [support procedure](../policies/security/support-cancellation-procedure.md) § 1 verifies mailbox control. Section 2 covers a locked-out learner, including the card and add-card completion date, hour and zone when there was no prior charge. Unresolved evidence goes to the owner.
- [Billing QA](../guides/qa/billing-and-entitlement.md) steps 15–17 and the observational TEST cases in `tests/e2e/stripe-hosted-portal-cancellation.spec.ts:175,224` cover the general portal, not a direct link. The cases check the stored period and immediate access after signed replay. They do not wait until expiry or prove the support procedure.
- [Stripe's deep links](https://docs.stripe.com/customer-management/portal-deep-links) take `flow_data.type = subscription_cancel` and `flow_data.subscription_cancel.subscription`. The profile sets when cancellation takes effect. See installed stripe-node 23.3.0, `cjs/resources/BillingPortal/Sessions.d.ts:255,288,339,367`, and [idempotency](https://docs.stripe.com/api/idempotent_requests). Different parameters under one key can fail.
- **Stripe TEST, 2026-12-28, API 2026-11-18.endive.** On isolated trial and active subscriptions the existing app profiles opened a cancellation flow with hosted confirmation. With cancellation scheduled for the current period end, a fresh session request returned HTTP 400, invalid request without a specific error code, both for `cancel_at_period_end=true` and for `cancel_at` at period end with the flag false. With `cancel_at` one day **after** the current period, Stripe allowed both flows. Another renewal is still due (`stripe-cancellation.ts:1–14`). All attempted session creations left the schedule unchanged. Test customers were removed. Do not parse Stripe's message or infer success from a 400.

## Impact

The old route made learners find the right plan and cancellation control in general management. Creating a portal session alone neither schedules cancellation nor shows that the learner confirmed it.

## Options

1. Open Stripe's cancellation review directly from a separate Billing action.
2. Build in-app confirmation or a prefilled email. Both would change more of the approved path and remain outside this decision.

## Resolution (decided)

Option 1. Keep management, email, approved copy, trial card restrictions and access through period end. The existing links still go to Billing. Keep Billing as the sign-in destination. Preserve the entitlement gate and Pricing recovery. A GET never submits a cancellation.

- Bind the intent to a server action. Resolve the current external ID from the authenticated user's subscription repository. Check the live subscription against the customer, user and current local mapping, including a change during the read. Refuse missing, ended, stale or mismatched targets and those already ending by the current period end. Never substitute another subscription. Let a learner stop the next renewal if cancellation is scheduled later. Use the existing cancellation normalization for both Stripe representations. Keep support and management reachable.
- Do not replay a general portal URL or skip current ownership checks via the result cache. Separate the Stripe request keys even on repeat submissions and keep the portal rate limit. Use a profile with period-end cancellation and no trial card updates. Check those settings on the selected configuration before opening direct review. Keep Stripe's confirmation and use the return URL for navigation. A signed update, not a return URL, establishes the change.
- The [owner checklist](../business/README.md#before-the-first-live-sale) retains the locked-out exercise and counsel's Q6 questions, including Colorado alongside the other jurisdictions in the brief. No legal determination here.

## Verification

- [x] Check the two email links, the sign-in destination, Pricing recovery without entitlement, keyboard access, mobile and desktop, repeat visits and GET safety. Confirm support remains available without completing the online flow.
- [x] Refuse missing, stale, changed-owner and already ending targets. Distinguish a later scheduled stop. Prove separate general and cancellation requests and keys. Exercise trial and paid direct review, reason and confirmation in Stripe TEST, retain Wallet and plan restrictions, and verify the intended subscription, period end, signed update, continued access and scheduled UI.
- [x] Run [Billing & Entitlement QA](../guides/qa/billing-and-entitlement.md) steps 1–17 on the merged dev preview. Complete sign-in from the Billing link, confirm the entitled learner returns there, verify the three webhook and consent outcomes and restore renewal. The owner enters the test card in steps 10a and 12.

Verified locally on 2026-12-28. Both renewal message tests passed. Desktop and mobile E2E reached Stripe by keyboard and checked the scheduled state and support link. The signed-out check verified the sign-in destination. The server tests rejected stale mappings and checked separate keys. In Stripe TEST the paid and trial cases left review, returned and confirmed without answering the optional question. Both kept their period end and access. Only the signed replay updated local Billing. Wallet and plan card controls were present for paid and absent for trial. These cases check immediate access, not the passage of time to expiry.

Verified on the merged dev preview on 2026-12-29 (#1920). Steps 1–17 passed. The owner completed both card steps on one disposable account. Trial start, card setup and paid checkout each had a processed event without error, a matching consent and an acknowledgment.

The permanent QA subscriber returned to Billing after sign-in. Both actions worked by keyboard and touch. The support link targeted the right address and the owner confirmed that it opened mail. Leaving review preserved renewal. Confirmation scheduled only the selected plan to end at its original cutoff, with Dashboard access intact. Reactivation restored renewal on the same saved card. Two distinct signed updates matched the changes and processed without error. Billing showed both actions again.

## Related

ADR-015, ADR-027, R11, R38, DEBT-414 F04 and F16, BUG-364.

Corrected 2026-12-23: distinguished the tested portal from manual support and recorded the owner’s trial verification decision.

Corrected 2026-12-28: recorded the direct-flow decision, sign-up fallback, both TEST refusals and limits of the prior hosted proof. Separated owner and counsel checks from engineering. The independent challenge clarified the entitlement gate and the TEST result for a later stop.
