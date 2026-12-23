# DEBT-550: Checkout Has No Verified Path for Applicable Sales Tax

**Status:** Open — verify the amount shown and collected before any charge that requires tax
**Priority:** P2
**Date:** 2026-12-23

---

## Summary

The [Terms](../policies/legal/terms-of-service.md) § 4 promise to show applicable taxes at checkout. Establish whether and how the app can quote, authorize and collect the same amount. [Q7](../business/legal-review.md) assigns taxability, sourcing, nexus and registration to the adviser. No tax liability or provider setting is inferred here.

## Evidence

`src/adapters/gateways/stripe/stripe-checkout-sessions.ts` requests automatic billing-address collection as needed (`billing_address_collection: 'auto'`) on subscription Checkout. Neither it nor the separate setup request asks Stripe to calculate tax. `lib/pricing-data.ts` and `lib/checkout-disclosures.ts` describe fixed prices. `src/adapters/jobs/send-due-renewal-notices.ts` uses plan amounts and `src/application/use-cases/send-due-renewal-notices.ts` formats those amounts.

## Impact

If a jurisdiction requires collection, an amount shown before consent may differ from an invoice. A cardless trial may have no billing address at signup. Adding a card later is a setup operation without a purchase total. Test location changes and varying debit authorizations as well as first payment.

## Options

1. Use provider calculation with verified location and product classification. Prove the final amount reaches the buyer, authorization, receipt and evidence at each step.
2. If a quote or the required notice cannot be provided in time, prevent the affected checkout or conversion until there is a supported path.

## Resolution

Open. Establish what the current requests and notices can support with TEST contracts. Before any taxable charge require the applicable display, collection and notice behavior from Q7 and Q1. The registration decision stays on the [owner checklist](../business/README.md). No purchase, live check or tax activation is authorized here.

## Verification

- [ ] Exercise monthly and annual paid entry, no-card expiry, adding a card, first invoice, renewal, changes of location, exemptions, unknown location, failure and refund. Compare itemized tax and total with consent, notice, invoice and refund.
- [ ] Where collection applies, prove the approved path test-first including any advance notice for a varying debit. Otherwise document the decision and the trigger to revisit before expanding into a taxable jurisdiction. Keep private facts out of the record.

## Related

DEBT-414 Q7, ADR-027, DEBT-501.
