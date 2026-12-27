# DEBT-553: Commercial Terms Have No Single Owner

**Status:** Open — build one inner offer module, and tests that tie live copy to it, before the next offer change
**Priority:** P3
**Date:** 2026-12-27

---

## Summary

DEBT-530 closed on 2026-11-15 with its work in Waiting, until a pull request changed the pricing data, the consent texts, the support address, the Terms or a blocking-status list. #1906 (DEBT-414 F19b) changed the first two and was released on 2026-12-27, so the work is due. This record carries it, with the evidence read again on that release.

Several commercial terms are typed by hand in each place that shows them: the trial length, the plan amounts, the yearly saving, the support address, and the Terms version and its date. Which Stripe statuses block a second checkout is listed twice, and a third place decides it by falling through.

They agree today. #1906 gave the granted trial length one owner in the domain, and typed the support address in four more live messages.

## Evidence

Read on `846e8f95d`, the release of #1906.

- **Trial length.** `GUARANTEED_TRIAL_MS` (`src/domain/services/trial-offer.ts:11`) decides what a buyer is granted, and it replaced the private constant DEBT-530 found. No live copy reads it. "7" is typed in `lib/pricing-data.ts:43,55,126`, `app/pricing/plan-consent-dialog.tsx:106`, `app/pricing/pricing-view.tsx:268`, `app/(marketing)/checkout/success/page.tsx:61` and `app/(marketing)/terms/terms-content.ts:9,45`.
- **Amounts and saving.** `lib/pricing-data.ts` holds each amount twice, as `price` and `amountCents` (`:36,38` and `:47,49`), and types the saving (`:53`). The Terms state both amounts at `terms-content.ts:9,43`.
- **Support address.** `lib/support.ts:4` exports it for error pages and the checkout success page. Two more constants hold it for email (`src/application/shared/renewal-notice-email-format.ts:3,4`), and a third string embeds it (`:8`). It is typed again in `lib/pricing-data.ts:21,77`, `lib/refused-trial-card-notices.ts:19,25`, `app/(app)/app/billing/page.tsx:110,111,276,277`, `app/pricing/page.tsx:276`, `app/pricing/pricing-view.tsx:276`, the Terms (seven times) and the Privacy Policy (five times).
- **Terms version and date.** `TERMS_VERSION` (`lib/pricing-data.ts:17`) and `effectiveDate` (`terms-content.ts:6`) are separate literals. `TERMS_CONTENT_SHA256` covers only the body, so it cannot notice a wrong date.
- **Blocking statuses.** `BLOCKING_SUBSCRIPTION_STATUSES` (`src/adapters/gateways/stripe/stripe-checkout-sessions.ts:75`) and `BLOCKING_STATUSES` (`src/adapters/jobs/reconcile-stripe-subscriptions.ts:22`) name the same six Stripe statuses. The domain has its own list (`src/domain/value-objects/subscription-status.ts:40`), and `determineNonEntitledReason` (`src/domain/services/entitlement.ts:23`) reaches `manage_billing` by falling through instead of reading it.
- **What tests catch.** `lib/pricing-data.test.ts` pins the amounts, the version and the Terms hash. `lib/checkout-disclosures.test.ts` pins every registered text and requires the live consent text to match its entry. `src/domain/services/entitlement.test.ts` covers five of the eight statuses in a current period and two in an expired one. No test compares a displayed trial length, saving or support address with its source, or the Terms date with its version.

## Impact

Changing one copy can leave another stating old terms. An author can update separate expectations without proving that the granted offer and every page agree. No mismatch exists today. It matters most when an offer changes, and a price change is already held until DEBT-501's design ships.

## Options

1. **One inner offer module,** read by the live copy, with tests that tie the literal legal text to it. *Recommended.*
2. **Tests only.** Keep every literal and compare each with its source. Cheaper, and it leaves the copies scattered.

## Resolution (decided)

Option 1, as DEBT-530 decided on 2026-11-15, updated for #1906. Each step starts with a failing test.

- **The module** holds the plan amounts, the trial days and the support address in an inner layer. `GUARANTEED_TRIAL_MS` derives from its trial days. `lib/pricing-data.ts`, `lib/support.ts` and the email constants read it, and the displayed price and saving are computed from the amounts. Use cases import nothing from `lib/` or `app/`.
- **Evidence stays literal.** The Terms, the Privacy Policy and both disclosure registries keep their typed text, because they record what was published or accepted. Tests compare the current legal text and the current registry entries with the module. Past entries are only pinned by hash, as now. A dated trial's entry also keeps its own amounts and Terms hash.
- **No wording changes.** The consent texts must stay identical to the byte, which their pinned hashes prove. New wording for a consent text needs a new disclosure version and the owner's approval (ADR-027).
- **The Terms date** is derived from `TERMS_VERSION`.
- **Blocking statuses.** Checkout exports its list and `isBlockingStatus` reads it, so the reconcile still skips a status it does not know. It must not call `getBlockingSubscriptionStatus`, which throws on one and would fail the row. `determineNonEntitledReason` reads the domain list and keeps its answers.
- **Not here.** Whether Stripe charges the amount shown, and plans on an old price ID, belong to DEBT-501's Waiting row.

## Verification

- [ ] Trial days, amounts, saving and support address each have one source, and a test fails when live copy or current legal text states another value.
- [ ] The Terms date is derived from `TERMS_VERSION`, and every registered disclosure is unchanged.
- [ ] Checkout and the reconcile read one Stripe-side list, and the reconcile still skips an unknown status.
- [ ] `determineNonEntitledReason` reads the domain list, with tests for all eight statuses in current and expired periods.

## Related

- DEBT-530 (closed): the original finding and decision.
- DEBT-524 (closed): found the separate status lists.
- DEBT-501 (Waiting): recorded plans and the price-ID rule.
- DEBT-414: renewal consent and F19b.
