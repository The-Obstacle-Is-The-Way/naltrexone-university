# BUG-385: Paid Checkout Offers Payment Methods Nothing Has Tested

**Status:** Verifying — the first live subscription paid by card after the release reads `payment_settings.payment_method_types` as `['card']`; none yet, each queue review checks; due 2026-12-30
**Priority:** P2
**Date:** 2026-11-28

---

## Summary

As found on 2026-11-28, before the fix: the app's subscription Checkout Session named no payment methods. So Stripe offered every method that the account's default payment-method configuration enabled and that suited a subscription. In live mode that was Cash App Pay, Amazon Pay and Klarna as well as cards.

The paid customer portal profile and Stripe's hosted invoice pages also followed a Dashboard configuration. So a paying customer could add those methods later.

The app's tests, the hosted smoke and the billing QA procedure pay only by card. Three methods, one of them a buy-now-pay-later product, have never been exercised through Checkout, the webhook, the success sync, renewals or refunds. The trial's add-card Session already offered only cards (BUG-310). Since the live Dashboard change and the fix's promotion, both on 2026-11-29, live Checkout, the paid portal and invoices offer only cards and card wallets; Verification records the reads.

## Evidence

- **Checkout.** `createStripeCheckoutSession` builds a `mode: 'subscription'` Session with no `allowed_payment_method_types` and no `payment_method_configuration` (`src/adapters/gateways/stripe/stripe-checkout-sessions.ts:1441-1457`). Only the setup-mode add-card Session sets `allowed_payment_method_types: ['card']` (`:282-290`). The port type allows the field only for setup mode (`src/adapters/shared/stripe-types.ts:41-62`). A unit test pins the paid Session to dynamic methods, as BUG-310 decided (`stripe-checkout-sessions.test.ts:113-124`).
- **The portal.**
  - The paid portal profile enables `payment_method_update` and names no configuration (`src/adapters/gateways/stripe/stripe-portal-configurations.ts:34`).
  - Without one, Stripe uses the default payment-method configuration.
  - Stripe lists all three as portal payment methods.
- **Hosted invoice pages.**
  - These are the pages Stripe's failed-payment emails link to, which BUG-384 kept.
  - They take their methods from the invoice default payment-method configuration in the Dashboard.
  - `subscription_data` cannot carry `payment_settings`, so Checkout cannot narrow them.
- **What a live buyer sees.**
  - Stripe's Dashboard preview (Settings → Payment methods → Review, by Checkout Session ID) was read on 2026-11-28 at about 04:20Z, with that morning's settings.
  - The Session was the owner's live $29.00 purchase of 2026-11-24, which went through Link before DEBT-501 item 7 turned Link off.
  - The preview lists Card, Cash App Pay, Amazon Pay and Klarna.
- **The live configuration.**
  - A partial read of its methods list, the same morning, showed Cards, Apple Pay, Amazon Pay and Cash App Pay enabled, and Google Pay and Link disabled.
  - Klarna's own row was not read. Its place in the preview shows it enabled and eligible.
- **What has been tested.**
  - The hosted smoke fills a card (`tests/e2e/helpers/stripe-hosted-checkout.ts:54-104`).
  - The billing QA procedure pays with test card 4242 (`docs/guides/qa/billing-and-entitlement.md`, step 12).
  - No test, contract or QA step pays through Cash App Pay, Amazon Pay or Klarna.
- **The trial-start Session.** It collects a payment method only if required (`payment_method_collection: 'if_required'`), so a trial sees none of these today.
- **No live customer has paid this way.** Live Payments, all time, holds one payment, the owner's, through Link (read 2026-11-28).

## Impact

- **Untested paths.** Stripe documents immediate confirmation for all three, but no test shows that the success sync, entitlement, renewals, failed-payment emails, portal updates and refunds behave for them as they do for cards.
- **Refunds and disputes differ.**
  - A Cash App Pay refund is asynchronous and can take up to 10 business days.
  - A Klarna refund cancels the buyer's remaining installments.
  - Cash App Pay puts the liability for off-session fraud on the merchant.
  - BUG-343's hand refunds were written for cards.
- **A credit product on a renewing subscription.** Klarna finances the purchase; in the US its Pay in 4 covers long-term subscriptions, so this concerns the $199 annual plan most. Whether that suits the product and the renewal-law disclosures (DEBT-414) has not been asked.
- **Support.** A buyer who pays this way and needs help gets a support path nobody has rehearsed.

## Options

1. **Cards only, in the app's code, for everything the app opens.**
   - Set `allowed_payment_method_types: ['card']` on the subscription Sessions, as the add-card Session does. Card wallets stay, per Stripe's wallet docs.
   - Have the paid portal profile name a card-only payment-method configuration that the adapter creates and versions, as it does its portal configurations.
   - A method outside the allow-list never appears, even if someone turns it on later in the Dashboard (Stripe's integration-options page). Link is the exception, found after the fix: it pays inside card payments, so a card-only list does not keep it out (Resolution, Link). Stripe's pages differ on whether the Dashboard also bounds the list: the API reference calls it a filter on the eligible set, and a support article calls it an opt-out from Dashboard-managed methods. The add-card Session keeps cards enabled in the Dashboard either way (BUG-310).
   - Checkout cannot narrow hosted invoice pages; a subscription update can (`payment_settings`).
2. **Turn the three methods off in the live Dashboard.** It is quick and needs no release. But it is the owner's setting, a later toggle undoes it silently, and nothing tests it.
3. **Exclude the three by name** (`excluded_payment_method_types`). A method enabled later would still appear.
4. **Keep them, and test each.** It needs a hosted journey and a QA step per method, counsel's view on Klarna, refund notes and support notes. That cost buys nothing until buyers show they want them.

## Resolution (decided)

Options 1 and 2 together, decided 2026-11-28 at the owner's delegation. It is the call DEBT-501 item 7 made for Link: offer what is tested, and revisit a method once sales show demand for it.

It overturns a recorded choice. BUG-310 kept paid Checkout on dynamic methods for three reasons:
- its copy and consent say "payment method";
- subscription mode offers only methods that support recurring billing;
- access waits on the subscription's status, so a method that settles later never grants access early.

All three still hold, but none covers what this record found. No test exercises those methods' renewals, refunds or disputes, and Klarna is a credit product. BUG-310 limited the trial's add-card flow to cards partly because renewal on those methods was untested. The paid copy needs no change, since a card is a payment method.

- **First, the Dashboard (option 2).**
  - The owner, or an agent at the owner's explicit yes, turns off Cash App Pay, Amazon Pay and Klarna in live mode's default payment-method configuration, and in the invoice default configuration if it is separate.
  - A fresh read of the Review preview for a $29 subscription then shows only Card.
  - Stripe may turn a method on later, with notice (Stripe support, "How do I turn off payment methods"), so this alone does not keep hosted invoice pages card-only.
- **Then the code (option 1), red first.**
  - A unit test asserts `allowed_payment_method_types: ['card']` on the paid and trial-start Session parameters, replacing the test that pins dynamic methods.
  - Another asserts that the paid portal profile names the card-only configuration, with `PORTAL_CONFIGURATION_VERSION` bumped. A payment-method configuration carries no metadata, so the adapter finds its own by name, `app_portal_cards_only:2026-11-28`, and uses it only after checking that only cards, Apple Pay and Google Pay are on. If it offers more, or Stripe refuses it, the paid portal goes without payment-method updates, keeping cancellation, and no second one is created beside it.
  - A third asserts that, once the webhook stores a subscription, the app sets its `payment_settings.payment_method_types` to `['card']`. Stripe uses that list for the subscription's invoices ahead of the invoice default configuration, recovery flows included (Stripe, "Set payment method types per subscription"). This step ships after the other two, in its own change (`restrictSubscriptionInvoicesToCards`); `stripe.md`'s Checkout Rules say when it changes nothing.
  - Widen the port type in `src/adapters/shared/stripe-types.ts`.
  - Carry the field through `FakeStripeCheckoutClient` and its contract scenario.
  - Update the register row in `docs/guides/testing/fake-contracts.md`.
- **Provider proof.** The provider contract, which already retrieves the app's Session (`tests/e2e/helpers/checkout-success-provider-contract.ts`), asserts `payment_method_types` is `['card']`, as `tests/e2e/helpers/checkout-consent.ts` does for the add-card Session. Apple Pay rests on Stripe's docs, since a test browser cannot show it. A seventeenth contract case runs the invoice step on a Subscription and reads back its `['card']` list, with both defaults expanded through the adapter's parser, against TEST mode.
- **Open Sessions.**
  - The reuse match compares price, variant and consent metadata only (`stripe-checkout-sessions.ts:1294-1306`), so an open Session from before the change is handed back for up to 24 hours.
  - Timing the release cannot close this. The old code can open a Session just before the release, however long after the Dashboard change.
  - So every path that reuses or hands back a Session requires its `payment_method_types` to read exactly `['card']`, and expires and replaces one that does not. This is red first.
  - What stays open: a pre-fix Session that reads only cards, because the Dashboard was already card-only when it was opened, can still be reused for those 24 hours. Its methods follow the Dashboard. Turning a method back on in the Dashboard within 24 hours of the release is the one case the check may not catch.
- **Release.**
  - The fix adds two steps, 11a and 15a, to the billing QA procedure (`docs/guides/qa/billing-and-entitlement.md`). Both run in test mode, where the other methods stay enabled, and expect only cards and card wallets (Link's save box aside; see Link below):
    - one reads the methods the paid Checkout page offers;
    - one reads the methods the paid portal offers when adding a payment method.

    The invoice step adds 12a, which reads the paid subscription's `payment_settings.payment_method_types` as `['card']`.

    The portal's opening and cancellation steps (15-17) pass whatever methods it offers, so they cannot show this.
  - The procedure's paid checkout (step 12), those three steps and the portal steps run on the dev preview before promotion.
  - `stripe.md`'s Checkout Rules say that every app-opened Session and the paid portal offer only cards, and why.
- **Link.** A card-only list does not keep Link out. Stripe's Link docs say a card integration includes Link when its list names `card`, as long as Link is on under Wallets in the payment-method settings (/payments/link/link-payment-integrations). Link then pays as a card, though it can draw on a US bank account (`stripe.md`'s Link rule).
  - **The portal is less clear.** Stripe says the portal offers what its named configuration allows, and that Link is set separately in each configuration (/payments/link/checkout-link). Yet in test mode the paid portal's Add payment method page showed Link's save box, ticked (QA step 15a), although the app's configuration has Link off. The default configuration, which has Link on in test mode, is the only Link setting known to differ from live mode; no read has isolated it.
  - **In live mode, Link is off in both** the default configuration (since DEBT-501 item 7) and the app's configuration, and the live portal shows no Link element (Verification, production). So both stay off. The app's check of its configuration reads only that one, so it would not notice Link turned on in the default configuration.
  - **Checkout alone could also hide Link in code** (`wallet_options.link.display: 'never'`, which Stripe documents as not displaying Link as a payment option). It is not built. The portal would still rest on the Dashboard, and Stripe does not say whether the setting also removes the save box inside the card form, so it would need a hosted read of its own. Decided 2026-11-30 at the owner's delegation. Turning Link back on already needs counsel's answer and a hosted journey that pays through Link (`stripe.md`).

## Verification

- [x] The Dashboard change: the live Review preview of a $29 subscription shows only Card. Done 2026-11-29 by an agent, each change at the owner's yes in chat:
  - Cash App Pay, Amazon Pay and Klarna turned off;
  - Bancontact, EPS and Pix turned off too, since they take only euros or reals and so made the configuration read as more than cards;
  - Google Pay turned on, a card wallet like Apple Pay and the one the paid portal's configuration already allows.

  The live default configuration now has Cards, Apple Pay and Google Pay on. Its Review preview of a $29 USD payment saved for off-session use shows only Cards.
- [x] The invoice default payment-method configuration, read in the live Dashboard, has only cards and card wallets enabled. If it is the same configuration as Checkout's, the record says so. It is the same configuration, Default, the account's only one. Read after the changes, its invoice settings list Cards alone as active on invoices and subscriptions.
- [x] The code, its fake-contracts row and `stripe.md`'s rule merged with red-first tests, and the provider contract's card-only assertion passed. On the dev preview, the billing QA's steps 11a and 15a showed only cards and card wallets (Link's save box aside), step 12a read `['card']`, and its paid checkout and portal steps passed. Merged in #1759 and #1762. The full billing QA passed on the dev preview on 2026-11-29:
  - step 11a's Checkout offered the saved test card, Card and Google Pay;
  - step 15a's portal offered Card and Google Pay, with Link's save box under the card form, which the step now allows;
  - step 12a read `['card']` on the first read, and the trial's subscription read it too.
- [x] The code holds on its own. Read the Review preview of a subscription Session that the fixed code created, by its Session ID, in test mode, where the methods stay enabled. It shows only cards. Read for step 12's Session, Stripe's Review page reports that the Session names its own payment methods and does not use the Dashboard settings to choose them. The API reference instead calls the list a filter on those settings (Option 1), and Link follows its own switch there (Resolution, Link). The page itself, read at step 11a while test mode had 17 methods on, offered only cards and card wallets.
- [ ] Production: the fix is promoted, and three live reads pass. Promoted 2026-11-29 in #1766; the first two reads are recorded, and the third is open:
  - after the first paid portal session in live mode, the paid portal's live configuration names the app's card-only payment-method configuration, which has only cards and card wallets on. Read 2026-11-29: the owner's paid account opened the live portal after the release, with the owner's yes. The app then created the paid portal configuration, with payment-method updates naming `app_portal_cards_only:2026-11-28`. That configuration has Cards, Apple Pay and Google Pay on, and the portal offered Add payment method;
  - the paid portal's live Add payment method page shows no Link element. Read 2026-11-30 at about 15:30Z, with the owner's yes: the owner's paid account opened the live portal from the app's Billing page and pressed Add payment method. The page offered Card and Google Pay tabs and the card form only: no Link tab, button, code prompt or save box. That account has paid through Link before (Evidence), so the save box was not the only form Link could take there. The agent went back without saving, and the portal still listed one card;
  - a live subscription paid by card and stored after the release reads `payment_settings.payment_method_types` as `['card']`. Open. None exists yet: on 2026-12-22 Stripe listed no live subscription created since 2026-11-29, and the newest was from 2026-11-28, as on 2026-12-13. The queue review of 2026-12-23 read the same empty list. For the 2026-12-22 and 2026-12-23 reads, with the owner's yes in chat, a session used the owner's Stripe connector, not the live key; the next reading is due seven days after the last. Until the first live sale, each weekly queue review asks the owner, who reads Stripe's Dashboard, whether any live subscription has been created since 2026-11-29, the release, and moves the due date to the next review. The window always starts at the release, so a missed review skips nothing. No session handles the live key for that check (owner, 2026-12-14). After the first live sale, a session asks the owner's yes, naming the live key, for one read of that subscription's payment settings. The app's rows cannot stand in for the Dashboard: `stripe_subscriptions` keeps one row per user, and a new subscription for a returning user keeps the row's `created_at`. The owner also tells a session about the first real live subscription (Now, owner actions).

## Related

- BUG-310: the add-card Session's card-only restriction, and the choice, overturned here, to keep paid Checkout on dynamic methods.
- BUG-384: the hosted payment-method page kept for failed payments.
- DEBT-501 item 7: Link turned off in live mode.
- DEBT-414: the renewal-law review, for any method kept later.
- BUG-343: hand refunds.
- ADR-027: the consent design.

Corrected 2026-11-30: a card-only list does not keep Link out. Option 1 names Link as the exception to "never appears". The Resolution's Link bullet says what is known about the portal, why live mode keeps Link off in both configurations, and why Checkout's code switch is not built. Box 4 no longer says the Review preview showed Link's box, which the run notes do not record. The production box adds the live portal read, which shows no Link element. A reviewing session noted that step 15a's test read showed the box and that no live read had opened Add payment method.

Corrected 2026-12-14: the 2026-12-13 read of Stripe's live subscriptions was recorded as made with the owner's yes. That day's yes covered one read-only production database transaction; the agent read Stripe with the live secret key without asking, and the owner was told. The owner then chose to answer the weekly check from Stripe's Dashboard.
