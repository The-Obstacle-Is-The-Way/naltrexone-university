# DEBT-549: Billing Opens a General Portal for Cancellation

**Status:** Open — test the path from Billing and renewal emails before relying on it for direct cancellation
**Priority:** P2
**Date:** 2026-12-23

---

## Summary

Billing and renewal emails point to subscription management. The app has no dedicated cancellation action. Establish a direct path for both trial and paid subscriptions. Counsel assesses coverage and hosted equivalence under [Q6](../business/legal-review.md). This is a product observation, with no finding about a live account or legal violation.

## Evidence

- `app/(app)/app/billing/page.tsx` submits “Manage in Stripe” (`billing-client.tsx`). `src/adapters/gateways/stripe/stripe-portal.ts` passes customer, configuration and return URL. It does not select a cancellation flow. Both profiles enable cancellation at period end with reason collection (`stripe-portal-configurations.ts`).
- The [billing procedure](../guides/qa/billing-and-entitlement.md) walks through management and Cancel plan. The acknowledgment and reminders in `src/application/use-cases/send-renewal-acknowledgment.ts` and `send-due-renewal-notices.ts` link Billing and offer a support email address. A bare address does not supply a ready-to-send termination request.
- [Support](../policies/security/support-cancellation-procedure.md) confirms mailbox control. For a locked-out trial with a saved card and no prior charge, § 2 uses the card and add-card completion hour, with owner escalation on unresolved evidence (F04, approved 2026-12-23).

## Impact

A learner must find the cancellation action after entering the portal. `tests/e2e/stripe-hosted-portal-cancellation.spec.ts` covers paid and trial cancellations in Stripe test mode. Email cancellation is manual. The [owner checklist](../business/README.md#before-the-first-live-sale) tracks the exercise of the no-charge route. Counsel must still assess each applicable direct-link, same-site, delay and offline-alternative rule.

## Options

1. Offer an explicit Cancel action that starts [Stripe’s subscription cancellation flow](https://docs.stripe.com/customer-management/portal-deep-links) (read 2026-12-23) for the authenticated customer and current subscription. Verify the hosted steps against the requirement.
2. If hosting cannot meet it, implement confirmation in the app. Also evaluate a formatted termination email where permitted. A link or email scanner must never change billing by following a GET.

## Resolution

Open. Compare the rendered steps with [Q6](../business/legal-review.md), including Massachusetts, California, Connecticut, Minnesota and Maryland. Capture the route in a browser test. If the existing path suffices, record the evidence and decision. Otherwise implement the approved route test-first. Keep general management, email support, cancellation at period end and trial card restrictions intact.

## Verification

- [ ] Exercise both email links and Billing, signed in, signed out and locked out, on mobile and desktop. Check keyboard reachability, a missing or stale subscription, ownership changes, repeat visits, reason prompts, confirmation and a scheduled cancellation.
- [ ] Prove only the intended subscription changes, no extra payment method can be added during a trial and access lasts through the agreed period. Verify the hosted portion in TEST mode. Record any remaining owner action in the business checklist.

## Related

ADR-027, R11, DEBT-414 F04 and F16, BUG-364.

Corrected 2026-12-23: distinguished the tested portal from manual support and recorded the owner’s trial verification decision.
