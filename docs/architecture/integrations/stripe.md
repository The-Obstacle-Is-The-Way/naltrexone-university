# Stripe Vendor Documentation

**Package:** `stripe` (version: `package.json`)
**API Version:** `2026-12-16.endive`, pinned in `lib/stripe-api-version.ts` (outbound SDK requests only; webhook endpoints carry their own versions, see [Webhook Endpoint API Versions](#webhook-endpoint-api-versions))
**Dashboard:** https://dashboard.stripe.com
**Docs:** https://docs.stripe.com
**Changelog:** https://docs.stripe.com/changelog

---

## API Version History

| Date | API Version | Impact | Notes |
|------|-------------|--------|-------|
| 2026-12-16 | `2026-12-16.endive` | Non-breaking | Pinned 2026-12-29 with SDK 23.4.0 (PR #1925, superseding Dependabot's #1916). Stripe marks all 33 entries non-breaking. [Wero](https://docs.stripe.com/changelog/endive/2026-12-16/adds-support-for-wero-a-pan-european-payment-method) adds a value to Checkout's `allowed_payment_method_types` and to `PaymentMethod.type`, which the app reads on expanded defaults. Both Checkout flows still send only `['card']`. The paid portal checks every method's display preference and rejects a configuration with `wero` turned on. These field changes require [full Billing & Entitlement QA](../../guides/qa/method.md#when-procedures-run) before promotion. The app does not request the new Checkout locales (`ar`, `he`), collect phone numbers in the Address Element, enable portal `browser_binding`, or use `radar_options.is_free_trial`, Subscription `collection_details` or semantic thin events. The new error code `billing_cycle_anchor_invalid_timestamp` applies to a Subscription update or invoice preview that sets `billing_cycle_anchor`. The app only reads that field and calls no invoice preview. The SDK's error and signature code is unchanged from 23.3.0. The live and test webhook endpoints stay at `2026-09-30.endive`, per the [decision](#decision). |
| 2026-11-18 | `2026-11-18.endive` | Non-breaking | Pinned 2026-12-08 with SDK 23.2.0 (PR #1825, superseding Dependabot's #1777). Stripe's changelog marks all 22 entries in this version non-breaking. The ones near this app's surfaces are optional and opt-in: `automatic_tax.address_collection_precision` on Checkout Sessions, for a Session with `ui_mode: 'form'` and automatic tax, and the app sets neither; and `loss_message` on a Product's marketing features, shown on the portal's cancellation page, which the app never sets. The new error code `inactive_api_operation_confirmation_required` is documented for a blocked `POST /v1/accounts`, a Connect request the app does not make. None of the added fields are read or sent by this app. The SDK release changed two error texts that the app or its tests matched; see [SDK Error Text](#sdk-error-text). The live and test webhook endpoints stay at `2026-09-30.endive`, per the [decision](#decision). |
| 2026-10-28 | `2026-10-28.endive` | Non-breaking | Pinned 2026-11-19 with SDK 23.1.0 (PR #1711, superseding Dependabot's #1659). Stripe's changelog marks all 38 entries in this version non-breaking. The ones near this app's surfaces are optional and opt-in: Checkout `subscription_data.invoice_settings` fields and `payment_intent_data` on Session update, customer-portal `subscription_pause` and `after_expiration`, card-on-file usage fields, the `sequra` payment method, new tax ID types and error codes, and semantic thin events. None of the added fields are read or sent by this app. The new error code `subscription_update_trial_after_billing_cycle_anchor` applies to a Subscription update or invoice preview that sets `billing_cycle_anchor`; the app never sends that field and calls no invoice preview. The live and test webhook endpoints stay at `2026-09-30.endive`, per the [decision](#decision). |
| 2026-09-30 | `2026-09-30.endive` | **BREAKING** | Endive cutover, pinned 2026-10-13 with SDK 23.0.0 (PR #1483, issue #1479). Checkout Session create no longer accepts `payment_method_types` and answers it with a 400, so the add-card session sends `allowed_payment_method_types: ['card']` instead. Every other Endive breaking change was checked against what the app sends and reads, and none applies. The test endpoint and the enabled live endpoint use Endive; the legacy Dahlia live endpoint is disabled, per [Endive migration](#endive-migration-2026-10). |
| 2026-08-26 | `2026-08-26.dahlia` | Non-breaking | Pinned 2026-09-16 with SDK 22.6.1. Additive GA release: card funding-type restrictions in Checkout, Customer Session entitlement/portal components, Billie for invoices and subscriptions, standardized payment-method error codes. None of the added fields are read or sent by this app. |
| 2026-07-29 | `2026-07-29.dahlia` | Non-breaking | Pinned 2026-08-08 (PR #758, SDK 22.4.0). That upgrade introduced the `known \| OtherString` response-enum modelling described below. |
| 2026-06-24 | `2026-06-24.dahlia` | Non-breaking | Pinned 2026-07-02 (PR #551, SDK 22.3.0) |
| 2026-05-27 | `2026-05-27.dahlia` | Non-breaking | Pinned 2026-06-04 (PR #400, DEBT-404) |
| 2026-04-22 | `2026-04-22.dahlia` | Non-breaking | Pinned 2026-05-24 (PR #332) |
| 2026-03-25 | `2026-03-25.dahlia` | **BREAKING** | Dahlia cutover |
| 2026-01-28 | `2026-01-28.clover` | Historical | Former pinned version |
| 2025-03-31 | `2025-03-31.basil` | **BREAKING** | `current_period_end` moved to items |

Within a named release (Dahlia, Endive), Stripe states that only the first version carries breaking changes and every later monthly version is additive. Advancing the pin between monthly versions of one release therefore needs a changelog read for fields we touch, not a migration.

**How to check current version:**
```bash
git --no-pager show HEAD:lib/stripe-api-version.ts
```

`lib/stripe-api-version.ts` is the application's explicit API pin. `stripe config --list` displays CLI configuration, not the application's pin or a webhook endpoint's configured version.

---

## SDK Pin Coupling and Response-Enum Widening

`stripe-node` types its `apiVersion` constructor option as the exact string the SDK release pins. A minor SDK bump that advances the pinned version fails `pnpm typecheck` with `Type '"<old pin>"' is not assignable to type '"<new pin>"'` at `lib/stripe-client.ts` and at each test client built with the pin, until `lib/stripe-api-version.ts` is advanced with it. The two move together in one PR; never cast around the mismatch (DEBT-404, PR #758).

Since SDK 22.4.0 Stripe types response enums as `'known' | 'values' | OtherString` (`OtherString = string & Record<never, never>`) so integrations handle values that exist in the API before they exist in the SDK. The client-owned port in `src/adapters/shared/stripe-types.ts` mirrors that split:

- **Response fields** are widened with `StripeOtherString`: Checkout Session `mode`, `payment_method_collection`, and `status`; subscription list `status`. Checkout Session status widening arrived in SDK 22.6.0 (pinned to `2026-08-26.dahlia`); this repository mirrored it in the 22.6.1 upgrade.
- **Request filters** stay narrow (`StripeCheckoutSessionListParams.status`, `StripeSubscriptionListParams.status`) so the app can only ask Stripe for values it understands.
- Consumers narrow before acting: `hasRecognizedCheckoutSessionStatus` and `isValidStripeSubscriptionStatus` fail closed on values outside the known set, and `isSessionInactive` treats every reported status other than `open` (including the empty string) as not reusable; only an absent status defers to the expiry check.

A new widening in the SDK surfaces as `Type 'Stripe' is not assignable to type 'StripeClient'` at the composition root. `src/adapters/shared/stripe-types.test.ts` pins the whole contract (`expectTypeOf<Stripe>().toExtend<StripeClient>()`) so the adapter boundary also reports the incompatibility. These `expectTypeOf` contracts are enforced by `pnpm typecheck`, not by Vitest's runtime execution.

A major release can also remove a request field, and the SDK release that pins it drops the field from its request types. `stripe-types.test.ts` therefore also checks the field names of each request parameter type in the port against the installed SDK's, at every depth ("sends only request fields the pinned API version accepts"). A field the port still sends, and the SDK no longer knows, fails `pnpm typecheck` at that request type's assertion, rather than as a 400 at runtime. It checks names, not values: the SDK types request enums open-ended, so a removed enum value still needs the changelog read. Endive's removal of Checkout's `payment_method_types` is the case that prompted it (PR #1483): before this check, only E2E would have caught it.

### SDK Error Text

`stripe-node` words its errors for people, and a minor release can reword them without marking the change. The app and its tests depend on that wording in two ways:

- **A failed webhook verification is named by the start of the SDK's message** (`SIGNATURE_FAILURE_PREFIXES`, `src/adapters/gateways/stripe/stripe-webhook-signature.ts`), because the error carries no code. Stripe adds unsigned debug entries (`secret`, `destination`, `payload`) to some deliveries' `Stripe-Signature` headers. Since 23.2.0, when a mismatched header's `secret` entry disagrees with the configured secret, or its `payload` entry with the received body, the SDK words the failure from that entry: the message starts "Webhook signature verification failed" and, for the secret, names the configured signing secret's length and last four characters. Any other mismatch keeps the older wording, so both prefixes stay. Anyone can send those entries, so the reason stays `no_matching_signature` whatever they claim, and the SDK's text reaches neither the log nor the `INVALID_WEBHOOK_SIGNATURE` error.
- **An API error's `message` starts with the response's request ID** since 23.2.0: `[req_…] <Stripe's text>`. The app matches such messages only by `includes` or an unanchored pattern (`isAlreadyCanceledError`, the idempotency-mismatch patterns in `stripe-checkout-sessions.ts`, the other-mode check in `checkout-success-sync.tsx`); never anchor one at the start. The Stripe fakes raise their refusals with the same prefix (`stripeRefusal`, `src/adapters/gateways/stripe/test-helpers/stripe-refusal.ts`), and the fake↔Stripe contract requires the prefix and Stripe's text on both sides.

---

## Fields We Depend On

### Subscription Object

| Field | Location | Used In | Notes |
|-------|----------|---------|-------|
| `id` | `subscription.id` | Webhook handler | Subscription ID |
| `customer` | `subscription.customer` | Webhook handler | Customer ID |
| `status` | `subscription.status` | Webhook, billing page | `active`, `past_due`, etc. |
| `start_date`, `current_period_start` | `subscription.start_date`, `subscription.items.data[0].current_period_start` | Paid Checkout consent | The item's period must start with service and contain the original event time. |
| `current_period_end` | **`subscription.items.data[0].current_period_end`** | Webhook, checkout success | **MOVED in 2025-03-31** |
| `cancel_at_period_end`, `cancel_at` | `subscription.cancel_at_period_end`, `subscription.cancel_at` | Billing, cancellation review and renewal notices | The flag or a timestamp at or before the item period end means cancellation is scheduled for this period. |
| `items.data[].price.id` | `subscription.items.data[0].price.id` | Webhook handler, add-card completion | A new trial card requires exactly one price matching the accepted plan |
| `metadata.user_id` | `subscription.metadata.user_id` | Webhook handler | Our internal user ID |
| `payment_settings.payment_method_types` | `subscription.payment_settings.payment_method_types` | Card-only invoice step | Set to `['card']` (BUG-385); while it is null, Stripe chooses the methods itself |
| `default_payment_method.type` | `subscription.default_payment_method` with `expand` | Card-only invoice step | A non-card type: the step changes nothing |
| `customer.invoice_settings.default_payment_method.type` | `subscription.customer` with `expand` | Card-only invoice step | A non-card type: the step changes nothing |
| `trial_start`, `trial_end` | `subscription` | Trial consent evidence, add-card completion | Must be the end the buyer agreed to, at least seven days after the start (DEBT-414 F19b) |
| `metadata.offered_trial_end` | `subscription.metadata` | Trial consent evidence | The end the trial was sold with, in Unix seconds; its presence rules out the older evidence without one |

### Checkout Session Object

| Field | Location | Used In | Notes |
|-------|----------|---------|-------|
| `id` | `session.id` | Checkout success and consent recovery | Immutable source key for Checkout evidence |
| `client_reference_id`, `customer`, `consent`, `metadata` | Original signed Session | Consent verification | Require the same buyer, customer, subscription and offer, including Terms acceptance and the exact registered disclosure |
| `url` | `session.url` | Subscribe action | Redirect URL |
| `status` | `session.status` | Session reuse and live-retrieval checks | `open` / `complete` / `expired`; unknown values are treated as not reusable |
| `subscription` | `session.subscription` | Checkout success | Expanded subscription |
| `line_items` | `session.line_items` | Session reuse check | Needs `expand` |
| `payment_method_types` | `session.payment_method_types` | Session reuse and hand-back checks | Must read exactly `['card']`; a Session that offers more is expired, not reused (BUG-385) |

### Customer Object

| Field | Location | Used In | Notes |
|-------|----------|---------|-------|
| `invoice_settings.default_payment_method`, `default_source` | `customer` | Trial checkout | Either one set refuses the trial: Stripe could charge it when the trial ends (DEBT-414 F19b) |

### Cancellation from Billing

**Manage in Stripe** opens the general portal. **Cancel subscription** posts a separate action. The server finds the signed-in learner's subscription, retrieves it from Stripe and checks the local ownership and terms before and after requesting a session. Only the direct request includes [`flow_data.type = subscription_cancel`](https://docs.stripe.com/customer-management/portal-deep-links) and the server-selected subscription. Each review has a new Stripe key, reused only for retries of that request. A GET cannot start the action.

The selected profile must allow cancellation at period end without proration and disallow plan changes. A trial profile must also disallow payment-method updates. The learner confirms in Stripe. Opening review, returning and refreshing do not prove cancellation. Verify the current subscription and signed update as in [Billing QA](../../guides/qa/billing-and-entitlement.md). Keep management and email available when renewal is already off. On 2026-12-28 Stripe TEST refused a new cancellation review for both representations of an end-of-period stop (HTTP 400) and accepted one for a later stop.

### Checkout Rules

- **A trial is sold with its exact end** (`subscription_data.trial_end`, DEBT-414 F19b), never a day count. The end is fixed before the buyer agrees, far enough ahead that a page completed in its last second still gives seven full days ([ADR-027](../../adr/adr-027-free-trial-renewal-consent-and-notices.md#amendment--2026-12-24-the-trials-exact-end)).
  - The Session's metadata carries `checkout_variant: 'dated_trial'`, `renewal_trial_end` in Unix seconds and the hash of the text that named it. The subscription's metadata carries `offered_trial_end`. The app verifies the price, Terms version and hash, and cancellation method against the registered trial text version.
  - A new card setup needs the same buyer, subscription, plan and trial end as the checkout consent. After conversion at that end, a delayed webhook for a card saved in time keeps the original agreement and alerts support if the paid plan differs or is unknown.
  - Sessions and pending card setups from before this change still verify against their own older texts. Keep those texts registered.
  - Never roll back to a build from before this, and never revert it. That build rejects the new consent metadata, so a trial sold this way would get access but no consent record, no acknowledgment and no alert. Fix forward, in a release that still verifies these trials' consent. Stopping new checkouts first does not make going back safe: trials may already be sold, an open Session can be completed for up to 24 hours after it was created, and a page already open can start Sessions on the release it came from until that release is 12 hours old ([Skew Protection](../environments.md#vercel-skew-protection-analytics-and-budgets)).
  - Do not move a trial's end by hand in Stripe. It would no longer match the consent on record, so the learner could not add a card. Support then has to settle it ([procedure](../../policies/security/support-cancellation-procedure.md#6-a-trial-whose-consent-record-does-not-match)).
- **Stripe's public details carry the Terms and Privacy URLs.** Checkout's required Terms consent (`consent_collection: { terms_of_service: 'required' }`) depends on the live Terms URL, and test mode cannot show a missing live one. Treat any edit to Stripe's public details as release-blocking.
- **No out-of-band subscription Checkout Sessions.** A Session created outside the app activates nothing unless it sets the subscription's `metadata.user_id`, as the app's do (`subscription_data`, `src/adapters/gateways/stripe/stripe-checkout-sessions.ts`). Without it, the webhook skips each event that carries that subscription and acknowledges it, so Stripe does not resend it (`metadata_missing`, `src/adapters/controllers/stripe-webhook-controller.ts`), and the customer pays without access. With it but without our consent metadata, a subscription that passes the webhook's other checks, a configured price among them (`src/adapters/gateways/stripe/stripe-subscription-normalizer.ts:100-106`), can activate without recorded consent and raises an alert (`readCompletedSubscriptionCheckout` in `src/adapters/gateways/stripe/stripe-checkout-consent.ts`). Create subscription Sessions only through the app.
- **Stripe's customer emails carry no side door to a card.** In live mode, Settings → Billing → Subscriptions and emails has the 7-day trial reminder off and no link to the customer portal's login page, since 2026-11-25 (BUG-384). Both led to Stripe pages where a trial could add a card outside the app's add-card consent (ADR-027 decision 3); the app's own acknowledgment is the trial notice. Payment-method updates stay on the Stripe-hosted page, so failed payments can still be paid. A live trial on 2026-11-28 got the app's acknowledgment, and no Stripe email reached its inbox, spam or trash in the 18 minutes they were watched. Read these settings again after any change to Stripe's customer emails.
- **Link is off in live mode** (since 2026-11-28, DEBT-501 item 7). Stripe pre-ticks Link's "Save my information" box, so a buyer can pay through Link without noticing, as the owner's own live purchase did. Link can pay from a US bank account, while the add-card consent says "card". Turning it back on, in the default payment-method configuration, first needs [counsel’s answer](../../business/legal-review.md#q1-does-the-buyer-assent-to-renewal) (Q1, formerly DEBT-414) and a hosted journey that pays through Link. Test mode keeps it on. The hosted smoke tries to untick the box, but its helper skips that step silently when the box is not visible (`declineSavingInformation`, `tests/e2e/helpers/stripe-hosted-checkout.ts:137-149`). Since BUG-380's fix the helpers search every frame of Checkout's page. A 2026-11-29 TEST-mode run's failure snapshot, taken after its card step, showed the box inside Checkout's iframe, named "Save my information for faster checkout" and unticked.
  - **The app's card-only lists do not keep Link out** (BUG-385). Stripe includes Link in a card integration whose list names `card` (/payments/link/link-payment-integrations).
    - The portal is meant to follow its named configuration, where Link is set per configuration. Yet in test mode the paid portal showed Link's box although the app's configuration has Link off. Only the default configuration's Link switch is known to differ from live mode.
    - In live mode, with Link off in both, the paid portal's Add payment method page showed no Link element on 2026-11-30.
    - So keep Link off in both the default configuration and the app's. The app's check of its own configuration does not read the default one. Checkout could also hide Link in code (`wallet_options.link.display: 'never'`); the portal has no such option.
- **The app requests cards only** for Checkout, the paid portal and invoices on card-paid subscriptions (BUG-385). The [first qualifying live subscription check](../../business/README.md#at-the-first-live-sale) still needs to confirm the invoice setting. The tests, hosted smoke, billing QA and add-card consent cover cards.
  - Every Session the app opens sets `allowed_payment_method_types: ['card']`, so Stripe offers only cards and the card wallets the default configuration turns on, Link included when it is on, whatever else the Dashboard enables (the Link rule above).
  - Before the app reuses an open Session or hands one back, it requires `payment_method_types` to read exactly `['card']`, and expires one that offers more (`offersOnlyCheckoutPaymentMethods`, `src/adapters/gateways/stripe/stripe-checkout-sessions.ts`). A Session it has just created that offers more fails the checkout instead.
  - The paid portal names the app's own payment-method configuration, `app_portal_cards_only:<version>`, with only cards, Apple Pay and Google Pay on (`src/adapters/gateways/stripe/stripe-payment-method-configurations.ts`). Configurations carry no metadata, so the app finds it by name. If it offers anything else, or Stripe refuses it, the paid portal opens without payment-method updates, still with cancellation, and logs an error; the app never creates a second one beside it. The check reads only that configuration, so it cannot see Link turned on in the default one (the Link rule above). Change what it turns on with a new version in the code, not in the Dashboard.
  - After the webhook stores a subscription, the app sets its `payment_settings.payment_method_types` to `['card']` (`restrictSubscriptionInvoicesToCards`, `src/adapters/gateways/stripe/stripe-subscription-invoice-methods.ts`). Stripe uses that list, ahead of the Dashboard's invoice default configuration, for the invoices the subscription creates afterward, on the hosted invoice page and in payment recovery.
    - It changes nothing when Stripe will not update the subscription (canceled, incomplete or expired), when its list already reads only cards, or when its default payment method or its customer's invoice default is not a card, since Stripe says a payment from a default left out of the list fails (/invoicing/payment-methods).
    - A lasting refusal, or an answer it cannot read, is logged and changes nothing. Any other failure, a 409 conflict included, fails the delivery, so Stripe sends it again.

## Idempotent Requests

Stripe saves the status code and response body from the first request made with an idempotency key, and later requests with the same key return that saved result. Stripe permits pruning only after a key is at least 24 hours old; it does not promise deletion at exactly 24 hours. Replayed create responses for short-lived resources therefore are not proof of current live state. The subscription Checkout adapter keeps deterministic provider keys for concurrency collapse and retrieves each created or replayed Session before deciding from its status and expiry. When that result is inactive, the adapter uses Stripe's newest-first Checkout Session list through a bounded full-metadata scan to seed the existing recovery key from one unique tail; an open tail is live-retrieved and reused only while active, while ambiguity or scan failure retains DEBT-466's bounded deterministic walk. DEBT-470 records the provider-contract receipts and implementation bounds.

Two tabs can still open Sessions for different plans at the same moment, and a request that fails after its create leaves its Session open beside an earlier one. So before the adapter hands back any Session, whether it created it or found it open for the same plan and terms, it lists the customer's open Sessions (up to ten), keeps the newest still-active one that carries renewal metadata, and expires the other active ones (`handBackNewestOpenCheckoutSession`, BUG-245 and BUG-343). A failed listing or expire fails the request, and if the newest Session sells another plan, other terms or another trial end, as one from a concurrent request can, the adapter leaves it open and refuses with `subscription_offer_changed` instead of handing it back (DEBT-414 F19b). The adapter sets no idempotency key of its own on an expire: Stripe replays the answer saved under a key, server errors included, so a key fixed per Session would repeat one failed expire on every later request. The SDK gives each call a fresh key, shared only with that call's transport retry, so the next request tries again, and a Session that is no longer open is refused and then read to settle what it became. The Stripe Dashboard's Checkout setting "limit customers to one subscription" redirects a customer who already holds an active, past-due, unpaid or paused subscription away from Checkout to manage it. BUG-245 recorded the owner's note that it was on in live mode. On 2026-11-25 it read off there, and the owner turned it on; test mode's is off (BUG-384). Stripe documents it as that redirect and describes no check at completion, and its list of statuses leaves out `trialing`. In TEST mode on 2026-10-14, a second Session loaded and completed for a customer with an active subscription, and the test-mode setting was not checked (BUG-343). So the adapter checks the customer's subscriptions again just before it hands back a Session, and expires it if one appeared. When the webhook stores a completed subscription Checkout's subscription, it also ends the customer's other open subscription Sessions created before that event, which could otherwise be completed for up to 24 hours. An event for a user this environment does not hold sweeps nothing. Keep the setting on, with the customer portal's login link it requires: nothing in this repository sets or checks it. Stripe turns the setting off when the login link is deactivated, so read it again after any change to the link. The login link opens the Dashboard's default portal configuration, never the app's profiles; since 2026-11-25 that configuration offers cancellation at period end and no payment-method update or plan change (BUG-384).

A shorter Session lifetime (`expires_at`) was declined on 2026-11-15 at the owner's delegation (BUG-343). It can expire a page a person is still filling in. What refuses a second checkout, ends a second open page or cancels a second subscription instead, and within what limits, is in R24, R25 and R32 (`docs/product/business-rules.md`). The owner's steps are in the `stripe_duplicate_subscription` row of `docs/architecture/observability.md`.

**Docs:** https://docs.stripe.com/api/idempotent_requests

---

## Breaking Changes We've Hit

### BUG-045: `current_period_end` Moved to Items (2025-03-31)

**What broke:** Checkout success page and webhooks read `subscription.current_period_end`, which is absent on API >= `2025-03-31` (`undefined` when read in JavaScript).

**Stripe changelog:** https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end

**Fix:**
```typescript
// OLD (broken)
subscription.current_period_end  // undefined: property removed

// NEW (correct)
subscription.items.data[0].current_period_end  // number
```

**Affected files:**
- `app/(marketing)/checkout/success/page.tsx`
- `src/adapters/gateways/stripe-payment-gateway.ts`

**Detection:** Would have caught this if we searched changelog for "current_period" before upgrading.

---

## Webhooks We Handle

| Event | Handler | Purpose |
|-------|---------|---------|
| `customer.subscription.created` | `processWebhookEvent` | New subscription (may lack metadata) |
| `customer.subscription.updated` | `processWebhookEvent` | Status changes, renewals |
| `customer.subscription.deleted` | `processWebhookEvent` | Cancellation |
| `customer.subscription.trial_will_end` | `processWebhookEvent` | Subscription synchronization three days before a trial ends |
| `customer.subscription.paused` | `processWebhookEvent` | Pause (if enabled) |
| `customer.subscription.resumed` | `processWebhookEvent` | Resume from pause |
| `customer.subscription.pending_update_applied` | `processWebhookEvent` | Scheduled change applied |
| `customer.subscription.pending_update_expired` | `processWebhookEvent` | Scheduled change expired |
| `checkout.session.completed` | `processWebhookEvent` | Subscription synchronization and initial consent; for a subscription Checkout, once its subscription is stored, ends the customer's other open subscription Sessions created before the event (BUG-343); setup-mode trial payment-method completion |
| `checkout.session.expired` | `processWebhookEvent` | Subscription synchronization; setup-mode trial payment-method expiration |
| `invoice.payment_action_required` | `processWebhookEvent` | Synchronize the referenced subscription when payment needs action |
| `invoice.payment_failed` | `processWebhookEvent` | Synchronize the referenced subscription after payment failure |
| `invoice.payment_succeeded` | `processWebhookEvent` | Synchronize the referenced subscription after successful payment |

The gateway's `processWebhookEvent` delegates to `processStripeWebhookEvent` in `src/adapters/gateways/stripe/stripe-webhook-processor.ts`.

**Webhook endpoint:** `/api/stripe/webhook`

**Webhook secret:** `STRIPE_WEBHOOK_SECRET` env var. While a [major-release migration](#major-release-migration) overlaps two live endpoints, the route also verifies `STRIPE_WEBHOOK_SECRET_NEXT`.

---

## Recovering Checkout consent

**Owner and scope.** Ray owns the exception. Use the correct Stripe account, mode and endpoint. Get approval before a production lookup or live resend. Keep event, Session, subscription and customer identifiers, addresses and payloads in the authorized private tools. Do not paste them into alerts, tickets or PRs. The [alerts](../observability.md#operational-alerts) carry a kind and count at the application boundary. They can be suppressed for six hours. One notification can cover several cases.

### Act the same day

The alerts only notify. Unless one of Stripe's automatic retries succeeds, a missing agreement stays missing until someone resends the original event. Resending stops working at the first of these limits:

- **Stripe's resend window, for every checkout.** [Manual retries](https://docs.stripe.com/webhooks#manual-retries) work for 15 days after the event in the Dashboard and 30 days with the CLI.
- **The first renewal, for a paid checkout.** Once the plan renews, the original deadline can no longer be proved and the app refuses to record the agreement. A trial's original end can still be proved after it converts.
- **A changed account.** The app refuses if the stored subscription, customer or plan no longer matches the checkout, or the account was deleted.

Resending cannot repair evidence that was wrong at checkout. If step 2 finds that, or a limit has passed, go straight to the escalation in step 5.

### Recovery steps

1. **Find every affected completion.** For a webhook alert, search the private application logs for `Checkout consent needs review` across the whole window. Use each event ID to open its original `checkout.session.completed` in Stripe. For unusable evidence the companion warning carries the reason and, when available, the Session ID. A processed event or a successful checkout page alone proves no agreement. For a missing webhook or daily alert, use the read-only lookup below. Match the subscription to its original completed subscription Session and event in Stripe. If logs expired, also inspect Stripe's completions in the affected interval and compare each Session with its own consent. This catches rejected competitors absent from the current-subscription table. The local `stripe_events` ledger retains processed events for 90 days and holds IDs and times, not the original payload.
2. **Check the original evidence.** Confirm the buyer, local customer mapping, stored Stripe subscription and plan. Inspect the original event time, checked Terms consent, metadata, registered disclosure and commercial terms. Check the sole item's original period for paid service. For a trial check the original trial dates and any exact-end markers. A later paid period cannot prove the original deadline. The app can still flag conflicts with the signed fields of an existing agreement. Without a valid event time it also leaves other Checkout pages open to avoid expiring newer ones. A converted trial can still prove its original end. Never substitute the winning subscription, reconstruct evidence from current copy, edit a registered disclosure or create a substitute event.
3. **Check the Session first.** Look up `renewal_consent_records.checkout_session_id`. If it exists, leave it untouched. Compare its evidence and inspect all acknowledgment rows by `consent_record_id`, regardless of destination. A queued row is retried by the renewal job. For a quarantined send follow the [notice requeue procedure](../../guides/operations/requeue-renewal-notice.md). A conflicting agreement or a missing delivery beside existing consent needs owner review. Resending the event will never overwrite the record or queue a second copy.
4. **Recover only a missing agreement.** Correct the failing reader or delivery configuration first. With the original event verified and ownership confirmed, use **Resend** on that event for the app's `/api/stripe/webhook` endpoint, within the [limits above](#act-the-same-day). A retry can overlap automatic redelivery. The app verifies the signature again and refreshes Stripe under the subscription version check. For a processed event it can add the missing consent and acknowledgment together without rewriting the event or subscription.
5. **Verify the result privately.** Check one matching Checkout consent with the original acceptance time, text, Terms and deadline, one linked acknowledgment and its delivery outcome. A 2xx response alone is insufficient. Check the next scheduled watch. If the evidence, ownership or event is unavailable, the deadline cannot be proved, or an exception remains, escalate promptly to [Ray and counsel](../../business/README.md) for the billing and access decision before another charge. This procedure neither authorizes nor automates cancellation, a refund or blocking access.

### Current subscriptions missing a Checkout agreement or copy

Use this query only in an authorized, read-only session. It mirrors the daily check at query time. A missing agreement produces a null Session column. A non-null Session identifies an agreement without any acknowledgment row. A setup agreement can also say `initial_offer`, and account deletion can clear the buyer reference. Match by subscription, source and kind.

```sql
SELECT DISTINCT s.stripe_subscription_id, c.checkout_session_id
FROM stripe_subscriptions AS s
LEFT JOIN renewal_consent_records AS c
  ON c.stripe_subscription_id = s.stripe_subscription_id
 AND c.consent_source = 'stripe_checkout'
 AND c.consent_kind = 'initial_offer'
LEFT JOIN renewal_notice_deliveries AS d
  ON d.consent_record_id = c.id AND d.notice_kind = 'acknowledgment'
WHERE s.status IN ('active', 'trialing', 'past_due', 'paused', 'unpaid')
  AND s.current_period_end > CURRENT_TIMESTAMP
  AND COALESCE(s.started_at, s.created_at) <= CURRENT_TIMESTAMP - INTERVAL '1 hour'
  AND d.id IS NULL
```

## Webhook Endpoint API Versions

Stripe renders each event payload at the receiving endpoint's API version. An endpoint created without one has `api_version: null` and inherits the account default. `lib/stripe-api-version.ts` sets the version of outbound SDK requests only. It never changes the shape of what `/api/stripe/webhook` receives, and advancing it does not move any endpoint ([Stripe: webhook versioning](https://docs.stripe.com/webhooks/versioning)).

### Census (2026-10-11, read-only, GitHub #883)

| Surface | API version | Evidence |
|---------|-------------|----------|
| Code client pin | `2026-08-26.dahlia`; `2026-09-30.endive` from #1483; `2026-10-28.endive` from #1711; `2026-11-18.endive` from #1825; `2026-12-16.endive` from #1925 | `lib/stripe-api-version.ts`; `stripe@22.6.2` resolved in `pnpm-lock.yaml` (range `^22.6.1`), then `stripe@23.0.0`, then `stripe@23.1.0` (range `^23.1.0`), then `stripe@23.2.0` (range `^23.2.0`), then `stripe@23.3.0` (same range), then `stripe@23.4.0` (range `^23.4.0`) |
| Live endpoint `we_1Tejqg…` (`https://addictionboards.com/api/stripe/webhook`) | `2026-05-27.dahlia`, explicit | Disabled, not deleted, so a compatible rollback target below the [rollback floor](../../guides/release/promote-to-production.md#keyed-action-output-compatibility) can use it again. Delete it at the next major-release migration |
| Live endpoint `we_1UQ8O6…` (same URL) | `2026-09-30.endive`, explicit | The only enabled live endpoint, subscribed to all 13 handled events; see [Endive migration](#endive-migration-2026-10) |
| Test endpoint (the `dev` branch preview alias) | Found `null`, so the account default; `2026-05-27.dahlia`, explicit, from 2026-10-11; now `2026-09-30.endive`, explicit | `we_1T19r…` (created 2026-02-15) had no version. It was replaced on 2026-10-11 by `we_1UPPK…`, see [Test endpoint rotation](#test-endpoint-rotation-2026-10-11), and on 2026-10-13 by `we_1UQ2wp…` at `2026-09-30.endive`, see [Endive migration](#endive-migration-2026-10). The only test endpoint. Since 2026-12-01 its URL ends in the preview's protection-bypass value ([environments](../environments.md#previews-need-a-vercel-login)) |
| Account default, live and test | `2026-01-28.clover` | `api_version` on the latest events in both modes |

At the census, both endpoints subscribed to the same seven events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.trial_will_end`, `invoice.payment_succeeded` and `invoice.payment_failed`.

Delivery receipts:

- **Live.** Every recent live event checked on 2026-10-11 has `pending_webhooks: 0`. The live endpoint is the only one, so production's `STRIPE_WEBHOOK_SECRET` verifies its signatures. No secret value was read.
- **Test (at the census, before the rotation).** The `dev` preview deployment answered deliveries at the inherited Clover version with HTTP 200. Its 500s in the same hour failed with `Stripe subscription metadata.user_id is required`, on subscriptions that the provider-contract trial-clock smoke (`tests/integration/stripe-trial-clock-smoke.integration.test.ts`) creates without user metadata. That failure does not depend on the payload version.
- **Test (2026-10-12).** The trial-clock smoke's subscriptions are now skipped with a 200 (`metadata_missing`). The remaining failures came from the Checkout client contract (`tests/integration/stripe-checkout-client-contract.integration.test.ts`). Its subscriptions carried `user_id: 'debt472_contract_user'` and no `e2e_owner`, so each event reached the database with a `user_id` that is not a UUID and failed with Postgres `22P02`, and Stripe retried it. Those subscriptions now carry `e2e_owner: 'stripe-provider-contract'`, and the `dev` preview skips them as another owner's. The 06:55Z provider-lane run had left 14 events undelivered. A run at 07:59Z, with the tag, left none. Events from earlier runs retry until Stripe's three-day retry window ends.

### Decision

Endpoints follow the code pin's **major release** (Dahlia, Endive, …), not each monthly version.

- **Within a major release, the endpoints stay.** Stripe documents that monthly versions add and never break, and that an endpoint can move to any version in the same major release without code changes. Under Dahlia, the live endpoint therefore stayed at `2026-05-27.dahlia` while the client moved to `2026-08-26.dahlia`. Under Endive, the live and test endpoints stay at `2026-09-30.endive` while the client moved to `2026-10-28.endive`, then `2026-11-18.endive` and then `2026-12-16.endive`. Recreating the live endpoint each month would rotate production's signing secret and redeploy, now under live traffic, for no difference the parser can see. `stripe-webhook-schemas.ts` reads only fields that are stable within a major release and passes the rest through.
- **At a major release, the endpoints move,** following [Major-release migration](#major-release-migration). The test endpoint goes first.
- **The test endpoint mirrors the live endpoint's version, explicitly,** except while a major-release migration has moved it first. Preview then receives production's payload shape. An endpoint without a version follows the account default (`2026-01-28.clover`, before Dahlia), which is how Preview came to receive Clover payloads while production received Dahlia ones. Do not align them by upgrading the account default. That also changes how the Events API renders events, and every other caller that relies on the default.

### Event-set gap: handled but not subscribed

The code handles 13 event types ([Webhooks We Handle](#webhooks-we-handle)); at the census the endpoints sent 7. Five of the six never sent report changes to a subscription: `customer.subscription.paused`, `customer.subscription.resumed`, `customer.subscription.pending_update_applied`, `customer.subscription.pending_update_expired` and `invoice.payment_action_required`. A subscribed `customer.subscription.updated` usually reports the same change, but this census did not confirm that for each of them.

`checkout.session.expired` has no such substitute. PR #753 added its handling: a setup-mode add-card session that expires marks its trial payment-method setup operation `expired`. The renewal-notice cron's `pruneExpired` deletes only `expired` operations, so an abandoned add-card session stays `pending` and is never pruned. This confirms the gap that DEBT-501 item 7 suspected. Subscribing the live endpoint to all 13 handled events closes it. No backfill was needed: a live Stripe check on 2026-10-11 found no missed setup-mode expiry. The live receipt below covers subscription-mode expiry.

Fix status (endpoint configuration only; the version and signing secret are unchanged):

- **Test: done 2026-10-12.** In order, on 2026-10-11 UTC unless dated:
  1. The census found 7 events.
  2. All 13 were subscribed (15:00Z). A probe subscription-mode Checkout session, created and expired through the API at 15:01:40Z, produced a `checkout.session.expired` event with `pending_webhooks: 0`.
  3. Setup-mode sessions from other test runs then arrived (15:04:26Z, 15:05:15Z), and the preview answered 400 `Stripe webhook validation failed`. Its consent-state secret cannot verify a session signed in another environment, and every E2E run that exercises add-card creates and expires one. `checkout.session.expired` was removed, leaving 12.
  4. The replacement endpoint `we_1UPPK…` was created with those 12 events ([Test endpoint rotation](#test-endpoint-rotation-2026-10-11)).
  5. The webhook now skips such a session when it has an E2E owner and the session's Customer carries a different `e2e_owner` or is gone (`unverifiedSetupStateError` in `stripe-webhook-processor.ts`), as it skips another owner's subscription events (`e2e_owner_mismatch`, DEBT-386). A gone Customer counts because E2E teardown deletes its Customers, often before Stripe delivers the event, and with the Customer gone nothing is left to act on. A test-mode check on 2026-10-12 found that every CI run's add-card session named a Customer teardown had already deleted, while local runs' Customers persisted with their `e2e_owner`. A live Customer without that evidence, tagged with this deployment's own owner or with none, keeps the session a 400, so a misconfigured consent-state secret on the `dev` preview is still reported. Nothing is written either way. Production has no E2E owner, so it never makes the lookup and still answers 400.
  6. On 2026-10-12, once that change was serving on the `dev` preview (07:55:58Z), `checkout.session.expired` was added back to `we_1UPPK…`, making 13, still at `2026-05-27.dahlia`. Two test-mode probes, each an add-card setup session with a consent-state signature from another environment, were expired at 07:56:43Z. One named a Customer tagged with a foreign `e2e_owner`, the other a Customer deleted first, as E2E teardown deletes them. The preview answered both with a 200 skip (`foreign_environment` and `customer_gone`), and both events show `pending_webhooks: 0`.
- **Live: done 2026-10-11.** The live endpoint now subscribes to all 13 handled events, with `api_version` still `2026-05-27.dahlia`. A probe subscription-mode Checkout session, created through the API with the minimum 30-minute expiry, expired at 15:39:33Z. Its `checkout.session.expired` event shows `pending_webhooks: 0`, so production acknowledged it.

### Major-release migration

A pin that moves to a new major release (Dahlia to Endive) crosses a major-release boundary, not a monthly advance. Steps 1 and 2 come before the pin merges, step 3 rides the promotion that ships it, and step 4 follows:

1. Read the new release's breaking changes against [Fields We Depend On](#fields-we-depend-on) and the schemas in `stripe-webhook-schemas.ts`. During the overlap, payloads from both versions must parse.
2. Recreate the test endpoint at the new version, as in [Test endpoint rotation](#test-endpoint-rotation-2026-10-11), and exercise the handled events against Preview. Create it without the preview's protection-bypass value, which must not ride a command's arguments or its reply, then paste the full address into it in Stripe's Dashboard, as [environments](../environments.md#previews-need-a-vercel-login) describes.
3. For live, **overlap the two endpoints, then retire the old one** (decided 2026-10-13, PR #1483):
   - **Expand.** Create the live endpoint at the new version, with the same URL and events, and disable it at once. Put its signing secret in production's `STRIPE_WEBHOOK_SECRET_NEXT`, which the route verifies alongside `STRIPE_WEBHOOK_SECRET` (`stripe-webhook-signature.ts`). The promotion that ships the pin deploys both. Then enable the new endpoint. Every event now reaches both endpoints, both deliveries verify, and the `stripe_events` claim (insert on conflict, then a row lock) processes the event once.
   - **Overlap: the rollback window.** Both endpoints stay enabled for at least a week. Vercel's Instant Rollback serves a deployment with the environment variables it was built with ([Vercel: Instant Rollback](https://vercel.com/docs/deployments/instant-rollback)), so a deployment from before the promotion knows only the old secret. With the old endpoint still enabled, it keeps receiving deliveries it can verify, and Stripe retries the new endpoint's until production rolls forward. A rollback needs no extra step.
   - **Contract.** Disable the old endpoint, then set `STRIPE_WEBHOOK_SECRET` to the new secret and remove `STRIPE_WEBHOOK_SECRET_NEXT`. The next promotion deploys that. Disable rather than delete, as [Stripe's procedure](https://docs.stripe.com/webhooks/versioning) does: a disabled endpoint keeps its secret, so a rollback below the promotion only needs the old endpoint enabled again first. The [rollback floor](../../guides/release/promote-to-production.md#keyed-action-output-compatibility) records that. Delete the old endpoint at the next major-release migration.
   - **Why no event is lost or misapplied.** Production accepts both endpoints' deliveries throughout, so none is rejected on purpose. Arrival order cannot regress state, because the processor takes only the subscription's ID from a subscription event and reads the current subscription from Stripe.
   - **Rejected: a direct secret swap.** It needs no code, but it rejects one endpoint's deliveries on purpose through the cutover. Once the old endpoint is gone, an Instant Rollback to any earlier deployment would reject every delivery without an obvious error. The previous release must stay a valid rollback target.
   - **Rejected: upgrading the account default,** for the reason under [Decision](#decision).
   - **Not yet adopted: thin events.** Stripe's thin events carry no versioned payload, which would end endpoint migrations ([Stripe: webhook versioning](https://docs.stripe.com/webhooks/versioning)). The processor already reads current state from Stripe, which is the shape thin events need, but moving to them is its own change.
4. Retire the old endpoint only when nothing is left that only it could deliver: the [owed-events query](#census-commands) returns no event that only the old endpoint is owed. `pending_webhooks` cannot be the test, because it does not drop when the endpoint an event was owed to is deleted.

### Test endpoint rotation (2026-10-11)

Stripe fixes an endpoint's version at creation, so the test endpoint was recreated rather than edited. The same recreate-and-swap is step 2 of a major-release migration:

1. Created `we_1UPPK…` at `2026-05-27.dahlia`, with the old endpoint's URL and its 12 events: every handled event except `checkout.session.expired`, for the reason in [Event-set gap](#event-set-gap-handled-but-not-subscribed).
2. Set `STRIPE_WEBHOOK_SECRET` in Vercel Preview and Development to its signing secret, piped from a private file and confirmed by hash, never printed.
3. Redeployed the `dev` preview, so the branch alias serves a build with the new secret.
4. Probed with a test-mode trial subscription tagged with another `e2e_owner`. The new endpoint's deliveries returned 200 (`e2e_owner_mismatch` skip). The old endpoint's returned 400 `Webhook signature verification failed`, as expected once its secret was retired.
5. Deleted the old endpoint `we_1T19r…` and the probe customer, once the probe's events showed the new endpoint's acknowledgement with only the old endpoint's delivery outstanding (`pending_webhooks: 1`).

Each event reaches both endpoints while they overlap, and the `stripe_events` claim makes processing idempotent, so the swap loses no event.

### Endive migration (2026-10)

The [major-release migration](#major-release-migration) for `2026-09-30.endive` (issue #1479, PR #1483, superseding Dependabot's #1447).

**Test side: done 2026-10-13.**

1. Created `we_1UQ2wp…` at `2026-09-30.endive` at 10:28:43Z, with the URL, description and 13 events of `we_1UPPK…`.
2. Set `STRIPE_WEBHOOK_SECRET` in Vercel Preview and Development to its signing secret, from a private file. A pull of Preview matched it by hash; the secret was never printed.
3. Redeployed the `dev` preview (`dpl_6nwyb…`, still `dev`'s Dahlia code), so it verified only the new endpoint.
4. Probed at Endive with objects tagged `e2e_owner: endive-rotation-probe`: a trial subscription created, updated and canceled, and an add-card-shaped setup Session, expired.
   - The new endpoint's five deliveries parsed, and the preview skipped each with a 200. They were `customer.subscription.created`, `.updated` and `.deleted`, `invoice.payment_succeeded` (all `e2e_owner_mismatch`) and `checkout.session.expired` (`foreign_environment`). Dahlia code therefore parsed these five event types at Endive. The audit found no Endive change to a field that any handled event's schema reads.
   - The old endpoint's deliveries failed signature verification, as expected, so each event showed `pending_webhooks: 1`.
5. Deleted `we_1UPPK…` and the probe Customer. No event since 09:00Z was owed only to the old endpoint. Older test events from the 2026-10-12 06:55Z provider-lane run were still being retried to it and failing, as recorded under [Census](#census-2026-10-11-read-only-github-883); deleting it ended those retries. The lesson is in step 4 of the migration: an event's `pending_webhooks` stayed at 1 after the endpoint it was owed to was deleted, so the owed-events query is the check, and it has to cover every event, not a recent window.
6. At 14:02Z, resent `evt_1UQ2r3…`, created at 10:22:45Z before `we_1UQ2wp…` existed, to `we_1UQ2wp…` with `stripe events resend <event> --webhook-endpoint <endpoint>`. The preview verified it with the new secret and acknowledged it. A resend can therefore reach an endpoint created after the event, a way to deliver anything an endpoint is still owed.

The same probe confirmed Endive's Checkout change against the API itself. A setup Session sent with `payment_method_types` gets a 400 `invalid_request_error` that names the parameter. One sent as the adapter now sends it opens: `allowed_payment_method_types: ['card']`, `consent_collection`, `customer_email`, and no Customer. Its response still lists `payment_method_types: ['card']`, which the E2E consent helper reads.

**Live side: complete.** Production verifies the Endive endpoint's rolled secret; the Dahlia endpoint is disabled. #1479 and its pull requests hold the receipts. Every step that changes live state needs the owner's go-ahead.

1. Take the census. On 2026-10-13 there was one live endpoint, `we_1Tejqg…`: enabled, at `2026-05-27.dahlia`, with all 13 handled events. No live event was owed a delivery. The live default payment-method configuration had card available and on, which `allowed_payment_method_types: ['card']` needs, because it filters the enabled methods rather than naming them.
2. Once the promotion PR is open and its CI has passed, create the live endpoint at `2026-09-30.endive`, with the same URL, description and 13 events, and disable it straight away.
   - The response holds the signing secret. Under `umask 077`, extract the `secret` field alone into a private file (`jq -j .secret`). Never print it.
   - Don't create the endpoint through a tool that prints its response into a transcript, such as the Stripe MCP write tool. Use the Stripe CLI with a live key, or the Dashboard.
3. `vercel env add STRIPE_WEBHOOK_SECRET_NEXT production --sensitive < "$SECRET_FILE"`. Production's variables are sensitive and cannot be pulled back to compare, so step 6's probe is the check.
4. After `git fetch`, merge the promotion with `pnpm pr:verify-promotion <PR> --merge`. Its production deployment carries the pin and both secrets. Vercel holds the alias until `main`'s CI passes.
5. Once a production deployment of the promotion's merge commit is ready on the production domain and `/api/health` answers 200, enable the new endpoint.
6. Verify with a live probe event: a subscription-mode Checkout Session created and expired through the API, as on 2026-10-11. Both endpoints must acknowledge it, so it ends with `pending_webhooks: 0`. If it doesn't, disable the new endpoint again: production is still served by the old one.
7. After at least a week of overlap, contract:
   1. Check that the owed-events query returns no event owed only to the old endpoint.
   2. Disable `we_1Tejqg…`.
   3. Set `STRIPE_WEBHOOK_SECRET` in production to the new endpoint's secret, from the step 2 file or revealed on its Dashboard page, and remove `STRIPE_WEBHOOK_SECRET_NEXT`.
   4. The next promotion deploys this. A probe after it must again end with `pending_webhooks: 0`.
      - **If the new endpoint's secret is rolled during this step,** Stripe keeps signing with the old one only until the expiry the roll sets. The deployment serving production knows only the old secrets, so redeploy production before that expiry instead of waiting for a promotion.
8. Update the [census](#census-2026-10-11-read-only-github-883) rows and the rollback floor, record the receipts in the pull request and on #1479, and close #1447 as superseded.

**Rolling back below the floor.** The contract step leaves production verifying only `we_1UQ8O6…`'s rolled secret. Every production deployment built before 2026-11-13 00:46:25Z, when that secret replaced `STRIPE_WEBHOOK_SECRET`, knows only secrets no enabled endpoint signs with once the old Endive secret stops at about 2026-11-14 00:47Z. [Promoting to production](../../guides/release/promote-to-production.md#keyed-action-output-compatibility) records the floor. Since #1906, the trial rule in [Checkout Rules](#checkout-rules) forbids any rollback this far, so fix forward. These steps stay as a record of the procedure:

1. **Check the target, then enable `we_1Tejqg…` before switching traffic.** Confirm from the target deployment's configuration or delivery receipts that it verifies this endpoint's unchanged secret. Also check the target's code for PR #753's setup-mode `checkout.session.expired` handling: an older handler can acknowledge the event without expiring the setup operation, preventing a later resend from repairing it. Its creation date alone does not prove a build holds that secret; a target built before the endpoint existed cannot. If compatibility cannot be established, roll forward instead. Stripe does not queue events for a disabled endpoint. Run the [owed-events query](#census-commands) in live mode (`--live`), page through all results, and retain the incident's undelivered event IDs before rolling back.
2. **Roll back and recover the backlog.** Confirm successful deliveries to `we_1Tejqg…`. Events created while it was disabled do not arrive just because it is enabled again: resend the incident's undelivered events with `stripe events resend <event> --live --webhook-endpoint <full Dahlia endpoint ID>` and verify their delivery responses. Leave `we_1UQ8O6…` enabled. Its deliveries can fail signature verification on the old deployment; Stripe retries them for up to three days. A successful Dahlia delivery processes the event even while its Endive delivery remains pending.
3. **After rolling forward,** confirm successful Endive deliveries, disable `we_1Tejqg…`, and repeat the live owed-events query and delivery checks. Resend outstanding incident events with `stripe events resend <event> --live --webhook-endpoint <full Endive endpoint ID>`. The `stripe_events` claim prevents reprocessing a successfully processed event. Do not defer recovery until automatic retries stop: the Events API and CLI resend cover only the last 30 days ([Stripe retry limits](https://docs.stripe.com/webhooks#manual-retries)). An older gap needs reconciliation with the owner; an empty query cannot prove it was recovered.

### Census commands

```bash
# Test mode (read-only). List responses never include the signing secret.
# The test endpoint's URL ends in the preview's protection-bypass value, which
# must not be printed, so the filter cuts every URL at its query string.
stripe webhook_endpoints list --limit 20 \
  | jq '.data[] | {url: (.url | sub("\\?.*$"; "?…")), status, api_version, enabled_events}'
stripe events list --limit 10 \
  | jq -r '.data[] | "\(.created | todate) \(.type) api_version=\(.api_version) pending=\(.pending_webhooks)"'
# Live mode: add --live once `stripe login` has a current live key, or use the
# Stripe MCP read tools (GetWebhookEndpoints, GetEvents) in livemode.
# Never GetWebhookEndpoints in test mode: it prints the test endpoint's URL whole.
# GetEvents prints each event whole, and a live event can hold a customer portal
# link, a SetupIntent's client secret or a customer's details. Prefer --live
# with the events filter above; with GetEvents, read the fewest events that
# answer the question, and repeat only the fields that filter prints.

# Owed-events query: every event still owed a delivery to some endpoint,
# including one since deleted. Page with starting_after until has_more is
# false; add -d "created[lte]=<unix time>" to stop at an endpoint's creation.
stripe events list --limit 100 -d delivery_success=false \
  | jq -r '.data[] | "\(.id) \(.created | todate) \(.type) pending=\(.pending_webhooks)"'
```

An event read from the Events API shows its data at the account default when it was created. That is not necessarily the version an endpoint received.

---

## E2E Test Seeding (API-Based)

**Keep Stripe-owned DOM outside required PR CI.** Under DEBT-471, required E2E uses the Stripe API and CLI for provider-backed Checkout contracts and may verify the redirect to `checkout.stripe.com`, but must not interact with Stripe-owned markup. Hosted-DOM journeys remain in `stripe-hosted-*.spec.ts`, selected only by the scheduled/manual `stripe-hosted` project (`pnpm test:e2e:stripe-hosted`). That observational lane detects hosted-page drift without making Stripe's markup a merge dependency.

Our E2E tests seed subscriptions in `global.setup.ts` via `seedTestSubscription()` (`tests/e2e/helpers/seed-test-user.ts`), which:

1. Creates or finds a Stripe customer via `stripe.customers.list({ email })` / `stripe.customers.create()`
2. Attaches `pm_card_visa` (Stripe's built-in test payment method) as the default payment method
3. Creates a subscription via `stripe.subscriptions.create()` with the monthly price ID
4. Mirrors all data into `users`, `stripe_customers`, and `stripe_subscriptions` tables

**Key test payment methods:**

| Token | Card | Use Case |
|-------|------|----------|
| `pm_card_visa` | 4242 4242 4242 4242 | Succeeds immediately |
| `pm_card_visa_debit` | 4000 0566 5566 5556 | Debit card |
| `pm_card_chargeDeclined` | 4000 0000 0000 0002 | Decline testing |

**Docs:** https://docs.stripe.com/testing#test-payment-methods

---

## Test Mode vs Live Mode

| Environment | API Key Prefix | Webhook Secret |
|-------------|---------------|----------------|
| Development | `sk_test_` | `whsec_` (test) |
| Production | `sk_live_` | `whsec_` (live) |

**CLI for local testing:**
```bash
stripe listen --forward-to localhost:3000/api/stripe/webhook
```

---

## Upgrade Checklist

When upgrading Stripe SDK or API version:

- [ ] Read the [changelog](https://docs.stripe.com/changelog) entry for the new API version and the [stripe-node release notes](https://github.com/stripe/stripe-node/releases); grep the codebase for every field or enum the notes mark `⚠️`. Read the unmarked entries too for a reworded error: [SDK Error Text](#sdk-error-text) lists what matches the SDK's wording
- [ ] Search codebase for deprecated fields: `current_period_start`, `current_period_end` at subscription level
- [ ] Advance `lib/stripe-api-version.ts` in the same PR as the SDK bump; update the "Last reviewed" date in `lib/stripe-client.ts`
- [ ] Run `pnpm typecheck` — a `Stripe` → `StripeClient` assignability error means a response enum widened; widen the matching response type in `src/adapters/shared/stripe-types.ts` (never the request filter) and extend `stripe-types.test.ts`. A failure in "sends only request fields the pinned API version accepts" means the SDK removed a field the port sends; move the port to the replacement the changelog names
- [ ] Run the full gate including `pnpm test:e2e` — the required Checkout contract proves real TEST-mode Sessions and the success-sync path. `tests/integration/webhook-signature-ingress.integration.test.ts` separately verifies signed webhook ingress through the route handlers; neither contract proves live delivery from Stripe to a deployed endpoint.
- [ ] Run the read-only [webhook endpoint census](#census-commands) in live and test mode and put it in the PR: each endpoint's `api_version` (null means the account default), its enabled events against [Webhooks We Handle](#webhooks-we-handle), and `pending_webhooks` on recent events. An SDK or pin change never moves an endpoint, so this is the only check on the version payloads actually arrive at
- [ ] If the new pin starts a new major release (its suffix changes, as Dahlia to Endive), complete the test side of the [major-release migration](#major-release-migration) before merging. The live endpoints then overlap from the promotion that ships the pin, and the old one is retired after the rollback window. A monthly advance within the same major release leaves the endpoints where they are, per [the decision](#decision)
- [ ] Say in the PR which billing QA the promotion that ships it needs. A monthly version within the same major release needs only Section A and steps 13–15 when every changelog entry from the current pin up to the new version is non-breaking, no entry in that range changes a request field the app sends or a response field it reads, and the PR changes no billing code, route or screen. Otherwise the promotion runs the whole Billing & Entitlement procedure, card steps included ([QA method](../../guides/qa/method.md#when-procedures-run), item 2)
- [ ] Update this doc and `docs/architecture/integrations/README.md` with the new versions

---

## Sources

- [Stripe API Versioning](https://docs.stripe.com/api/versioning)
- [Stripe Changelog](https://docs.stripe.com/changelog)
- [Stripe API Upgrades](https://docs.stripe.com/upgrades)
- [stripe-node GitHub](https://github.com/stripe/stripe-node)
