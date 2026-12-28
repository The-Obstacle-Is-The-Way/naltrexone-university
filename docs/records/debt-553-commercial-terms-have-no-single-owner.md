# DEBT-553: Commercial Terms Have No Single Owner

**Status:** In Progress — the offer, consent and status checks passed, ready to close
**Priority:** P3
**Date:** 2026-12-27

---

## Summary

DEBT-530 closed on 2026-11-15 with its work in Waiting, until a pull request changed the pricing data, the consent texts, the support address, the Terms or a blocking-status list. #1906 (DEBT-414 F19b) changed the first two and was released on 2026-12-27, so the work is due. This record carries it, with the evidence read again on that release.

Live copy repeats the trial guarantee and support address. Plan prices and savings are independent of the amounts in cents. The Terms date and version are separate. Two adapters list the same checkout blockers. The domain separately decides which current subscriptions block checkout and which explanation a learner sees.

The values checked below agree. #1906 added four support messages (two refused cards and two failures to start adding one) and centralized the minimum grant. An immediate checkout can give over eight days. Seven days is the minimum.

## Evidence

Checked on the December 28 dev baseline. #1912 released #1906 on December 27 UTC.

- **Trial length.** `GUARANTEED_TRIAL_MS` (`src/domain/services/trial-offer.ts:11`) sets the least a buyer is granted, and it replaced the private constant DEBT-530 found. No live copy reads it. "7" is typed in `lib/pricing-data.ts:43,55,126`, `app/pricing/plan-consent-dialog.tsx:106`, `app/pricing/pricing-view.tsx:268`, `app/(marketing)/checkout/success/page.tsx:61` and `app/(marketing)/terms/terms-content.ts:9,45`.
- **Amounts and saving.** `lib/pricing-data.ts` holds each amount twice, as `price` and `amountCents` (`:36,38` and `:47,49`), and types the saving (`:53`), $29 × 12 − $199 = $149. The Terms state both amounts at `terms-content.ts:9,43`.
- **Support address.** `lib/support.ts:4` exports it for error pages and the checkout success page. Two more constants hold it for email (`src/application/shared/renewal-notice-email-format.ts:3,4`), and a third string embeds it (`:8`). It is typed again in `lib/pricing-data.ts:21,77`, `lib/refused-trial-card-notices.ts:19,25`, `app/(app)/app/billing/page.tsx:110,111,276,277`, `app/pricing/page.tsx:276`, `app/pricing/pricing-view.tsx:276`, the Terms (seven occurrences at `:17,46,50,63,91,95,107`) and `app/(marketing)/privacy/privacy-content.ts` (five at `:16,29,68,115,145`).
- **Terms version and date.** `TERMS_VERSION` (`lib/pricing-data.ts:17`) and `effectiveDate` (`terms-content.ts:6`) are separate literals. `TERMS_CONTENT_SHA256` covers only the body, so it cannot notice a wrong date.
- **Blocking statuses.** `src/adapters/gateways/stripe/stripe-checkout-sessions.ts:75–82` and `src/adapters/jobs/reconcile-stripe-subscriptions.ts:22–29` list `active`, `trialing`, `past_due`, `unpaid`, `incomplete` and `paused`. The other two [documented statuses](https://docs.stripe.com/api/subscriptions/object#subscription_object-status) are `canceled` and `incomplete_expired`. Stripe 23.3.0 also admits future strings (`cjs/resources/Subscriptions.d.ts:490`). Checkout rejects an unrecognized nonempty status but skips absent or empty ones (`:460–472`). Reconciliation normalizes its own row first and rejects an unknown status (`:92–103`, `stripe-subscription-normalizer.ts:76–83`). It skips another listed subscription unless its status is in the set (`:42–44,132–135`).
- **Domain.** `src/domain/value-objects/subscription-status.ts:40–41` names the corresponding six domain statuses. `determineNonEntitledReason` (`src/domain/services/entitlement.ts:23–31`) returns a reason, not a checkout decision. The current period's `paymentProcessing` blocks checkout but has its own message. Five others fall through to `manage_billing`. Its tests cover five of eight current and two of eight expired cases.
- **Existing tests.** `lib/pricing-data.test.ts:101–123` pins cents, cancellation method, Terms version and the body hash. The legal page tests separately pin dates and compare the bodies to publication copies. `app/pricing/page.test.tsx:222` checks the saving against the display string, without doing the arithmetic. `lib/checkout-disclosures.test.ts:107–186` hashes the registered texts and templates and resolves today's terms, indirectly checking today's four metadata fields through `lib/checkout-disclosures.ts:123–130`. It has no independent per-version pin for those fields once the live offer changes. The rendered examples at `:141–154` name the December version but supply today's terms.

## Impact

Changing one copy can leave another stating old terms. An author can update separate expectations without proving that the granted offer and every page agree. It matters most when an offer changes, and price changes are already held by the DEBT-414 and DEBT-501 rows in Waiting.

## Options

1. **One inner offer module,** read by the live copy, with tests that tie the literal legal text to it. *Recommended.*
2. **Tests only.** Keep every literal and compare each with its source. Cheaper, and it leaves the copies scattered.

## Resolution (decided)

Option 1, as DEBT-530 decided on 2026-11-15, updated for #1906. Each step starts with a failing test.

- **The module** holds the plan amounts, the trial days and the support address in `src/domain`, since `GUARANTEED_TRIAL_MS` derives from it and the domain imports nothing outside itself. `lib/pricing-data.ts`, `lib/support.ts` and the email constants read it, and the displayed price and saving are computed from the amounts. Use cases import nothing from `lib/` or `app/`.
- **Evidence stays literal.** The Terms, the Privacy Policy and both disclosure registries keep their typed text, because they record what was published or accepted. Tests compare the current legal text and the current registry entries with the module. Keep the existing text and template hashes and rendered examples. A dated trial's entry also keeps its own amounts, Terms version and hash, and cancellation method as literals, pinned by a new test. Resolve the historical examples with those pinned values and keep the live comparison separate. Read from the module, they would pass today and leave late completions unresolvable after an offer change.
- **No wording changes.** The consent texts must stay identical to the byte. Pinned hashes prove it for checkout, and the comparison with the approved ruling in `lib/pricing-data.test.ts` proves it for adding a card. New wording for a consent text needs a new disclosure version and the owner's approval (ADR-027).
- **The Terms date** stays literal. Derive the expected date from `TERMS_VERSION` in a UTC test. Generating the publication date in production could silently redate adopted text. Keep the Terms, Privacy Policy and registry source files byte-identical.
- **Blocking statuses.** Use the existing adapter module `stripe-subscription-status.ts` to share the Stripe membership check. Map the domain blockers there so there is no third policy to synchronize. Keep unknown-status handling with each caller, so the reconcile still skips a customer's other subscription whose status it does not know, which no test covers today. The row's own subscription already fails on one, and that does not change. `isBlockingStatus` must not call `getBlockingSubscriptionStatus`, which throws on one and would fail the row for the other subscription's sake. `determineNonEntitledReason` reads the domain list and keeps its answers.
- **Not here.** Whether Stripe charges the amount shown, and plans on an old price ID, belong to DEBT-501's Waiting row. DEBT-530's option also shared the two emails' footer and `formatAmount`. That is declined: they already share the address, policy text and line renderer, and each formats its own stored amount.

## Verification

- [x] Trial days, amounts, saving and support address each have one source, and a test fails when live copy or current legal text states another value.
- [x] A test compares the literal Terms date with `TERMS_VERSION`, every registered disclosure and the add-card consent are unchanged, and a test pins the terms each dated entry keeps.
- [x] Checkout and the reconcile read one Stripe-side list, and a test shows the reconcile still skips another listed subscription with an unknown status.
- [x] `determineNonEntitledReason` reads the domain list, with tests for all eight statuses in current and expired periods.

Verified locally on 2026-12-28. The offer and pricing tests caught duplicate literals, compared the published date in UTC and pinned the amounts, saving and support address. The 15 checked legal, test and registry files matched the dev baseline byte for byte. Both plans matched across 2,963 serialized comparisons of pricing, consent and renewal terms, including daylight saving time changes and a leap day. Changing a historical amount by one cent failed its independent pin. Checkout, the other-subscription skip and all 16 status and period combinations passed.

## Related

- DEBT-530 (closed): the original finding and decision.
- DEBT-524 (closed): found the separate status lists.
- DEBT-501 (Waiting): recorded plans and the price-ID rule.
- DEBT-414: renewal consent and F19b.

Corrected 2026-12-28: distinguished display and registry checks from independent pins, kept the published date literal, and put the shared predicate beside status translation to avoid coupling reconciliation to Checkout. The independent challenge separated historical example inputs from current offer checks.
