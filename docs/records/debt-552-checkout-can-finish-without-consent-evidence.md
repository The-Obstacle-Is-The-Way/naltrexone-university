# DEBT-552: A Checkout With Missing Consent Evidence Can Finish Without an Acknowledgment

**Status:** Open — detect missing evidence on current Checkout completions and test recovery without inventing consent
**Priority:** P2
**Date:** 2026-12-23

---

## Summary

A subscription can be recorded without a corresponding consent record or acknowledgment. Some paths warn and the webhook can finish successfully. Give the operator a reliable way to detect and resolve this case. This is a tested branch of the code. No production occurrence or legal conclusion is claimed.

## Evidence

- In `src/adapters/gateways/stripe/stripe-webhook-processor.ts`, `getInitialSubscriptionConsent` can return no evidence even when a subscription update is valid. The adjacent test “preserves subscription activation and warns” includes incomplete and mismatched evidence and a legacy Session.
- In `src/adapters/controllers/stripe-webhook-controller.ts`, only a persisted update **with** initial consent records that consent and queues the acknowledgment. Processing can still be marked complete. Retrying a queued delivery cannot recover one that was never created. A rejected write can leave a valid completion marked processed without either record. Redelivery repeats cleanup and invoice checks but does not retry the consent write. The duplicate alert covers an entitled competitor.
- The processor compares the supplied hash with the registered text’s hash. The processor copies amount, Terms and cancellation fields separately. Check those values against the accepted offer, including on paid Sessions.
- The [Checkout rules](../architecture/integrations/stripe.md#checkout-rules) already prohibit out-of-band Sessions. This investigation concerns the app’s own completions, including standard paid offers. DEBT-414 F19b separately verifies newly dated trial offers and protects conversion.

## Impact

The subscription can be current while proof of assent and the buyer’s copy are missing. A warning leaves no delivery to inspect or requeue. An older Session may legitimately use a different form of evidence.

## Options

1. Detect the exception at completion and track it to resolution through the operational alert path.
2. Reconcile current completions with consent and acknowledgment records. Distinguish a delayed webhook or an already recorded consent from lost evidence.

## Resolution

Open. Start with the current webhook and a missed-evidence test. Require an actionable signal and a documented resolution for each unresolved case. Preserve correct subscription reconciliation and historical readers. Recover only from verified original evidence. If it cannot be recovered, agree on the buyer remedy with the owner and counsel before further billing. Never manufacture a historical acceptance from current copy.

## Verification

- [ ] Test current paid and trial offers, legacy versions, missing or inconsistent evidence, failed verification, out-of-order events, duplicate delivery and retry after interruption. Include a valid disclosure hash with an inconsistent amount or Terms hash. Prove the outcome against Postgres.
- [ ] Test a late canceled or expired completion rejected in favor of a different current subscription, including redelivery. Distinguish a missing or foreign user from a consent that belongs here. Check retention after termination.
- [ ] Show that each valid completion has one correct consent and acknowledgment or a visible exception with an owner, a safe billing decision and a recovery procedure. Check no duplicate send or cross-account disclosure.

## Related

[Q1](../business/legal-review.md), ADR-027 decisions 4–6, DEBT-414 F19b and F21, DEBT-501.
