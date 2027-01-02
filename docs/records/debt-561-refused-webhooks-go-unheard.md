# DEBT-561: A Provider's Webhooks Can All Be Refused and Nobody Hears

**Status:** Open — challenge the options, then build one before the first live sale; due 2027-02-12
**Priority:** P3
**Date:** 2027-01-02

---

## Summary

Stripe, Clerk and Resend sign every webhook with a secret, and we keep a copy of it. If our copy is wrong, we refuse everything that provider sends. That can happen after a secret is changed on one side only, or after a rollback to a release that was built with an older one. Only a warning in the log shows it, and nobody reads the log (DEBT-505).

DEBT-559 alerts on webhooks that fail after their signature check, but not on these. Anyone can send a wrong signature, so such an alert would belong to whoever sends one.

## Evidence

Read from the code and the providers' documents on 2027-01-02.

1. **What we do.** Each of the three handlers writes one warning, such as "Clerk webhook signature verification failed", and answers 400 (`app/api/stripe/webhook/handler.ts`, `app/api/webhooks/clerk/handler.ts`, `app/api/webhooks/resend/handler.ts`).
2. **What the provider does.** Stripe sends an event again for up to [three days](https://docs.stripe.com/webhooks). Clerk and Resend send through Svix, which by default tries for [about 27 hours](https://docs.svix.com/retries). Stripe and Svix switch an endpoint off after several days of failures. Stripe never sends the events from that time by itself.
3. **What is lost.**

   | Provider | What we miss | What notices today |
   |---|---|---|
   | Stripe | Agreements made at Checkout, the copy for the buyer, renewals | The daily check for purchases without an agreement (`checkout_consent_missing`), within a day. The daily reconcile repairs each subscription. Both read only the subscriptions that we have stored. |
   | Stripe | A first purchase by someone who never got back to our page, which also stores it. They have no access until they press **Subscribe** again: that finds the purchase and stores it (BUG-321). | Nothing |
   | Clerk | A deleted account, whose subscription then goes on renewing. A changed email, so legal notices go to the old one (DEBT-511). | Nothing |
   | Resend | That a notice was delivered or bounced | Nothing |

4. **It can come back.** Production deployments from before 2026-11-13 hold a Stripe secret that no endpoint signs with any more. The [rollback list](../guides/release/promote-to-production.md#keyed-action-output-compatibility) rules them out, but by hand.
5. **It has not happened lately.** In the 30 days to 2027-01-02, production's log has four such warnings, two for Clerk on 2026-12-22 and two for Resend on 2026-12-23. They were probably our own checks after a release. That was not verified.

## Impact

A learner who deleted their account can be charged for months, and a renewal notice can go to an address that no longer works. That matters from the first live sale on.

## Options

1. **Ask the provider once a day.** Nobody can forge that answer. Stripe lists the events that it could not deliver (`GET /v1/events?delivery_success=false`). It also lists its live subscriptions, and each must have a stored row, whatever kept it from us. For Clerk, the daily job can check that each learner with a live subscription still has an account with the same email. Resend can be asked for the last notices that have no outcome.
2. **Alert when wrong signatures arrive and no good one has for a day.** One rule for all three. But a quiet day can pass without a webhook, and then one stranger's request would set it off.
3. **Alert on each wrong signature.** Anyone can set it off.
4. **Leave it,** and check each provider's dashboard by hand after a secret changes.

Option 1 looks best, Clerk first, because nothing else notices there.

## Verification

- [ ] An independent challenge of the options, before any code.
- [ ] With a wrong secret for each provider, an alert goes out within a day.
- [ ] A stranger's requests with a wrong signature raise none.
- [ ] A live subscription at Stripe that we have not stored raises an alert within a day.

## Related

DEBT-559 alerts on signed webhooks that fail. DEBT-511 is about the stored email. DEBT-552 built the daily check of agreements.
