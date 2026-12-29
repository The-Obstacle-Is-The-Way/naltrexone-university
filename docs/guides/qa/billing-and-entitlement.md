# Billing & Entitlement (Pricing States, Trial, Portal, Gate Redirects)

**Status:** Draft
**Created:** 2026-08-13
**Surfaces:** `/pricing`, `/checkout/success`, `/app/billing`, the `/app/*` entitlement gate, sign-up CTA handoff
**Preconditions:** **Vercel preview or local dev with Stripe TEST keys and Clerk dev instance** — never run mutating billing steps against production (live Stripe). A needs a browser signed out of the app; on a preview it stays signed in to Vercel, whose login guards every preview address ([environments](../../architecture/environments.md#previews-need-a-vercel-login)). B and C share one new TEST-mode account per run. Sign it up through the app with a Clerk test email address (one containing `+clerk_test`: the dev instance sends it no email and accepts Clerk's published test verification code `424242`) that starts with `qa-temp-<YYYYMMDD>-`, the run's date, so the dev instance's user list tells it apart from the permanent QA account, and never reuse it in a later run. It is the **non-entitled** user for B and the first-timer for steps 8–10a, since a trial starts only on a user's first checkout. Before step 11, make it the prior-subscriber who is non-entitled now: cancel its subscription immediately in the Stripe test dashboard, then wait until `/app/dashboard` redirects to `/pricing` and the plans offer **Subscribe monthly** instead of a trial. On a preview, D uses the permanent QA account named in Practice Core Flows' Preconditions: before step 13, sign out of the `qa-temp-` account, sign in as the QA account, bring it to the entitled state those Preconditions describe, and finish step 17 so that step 16's cancellation is undone. A local run may instead use the subscriber that step 12 produces. Optional step 18 needs one more `qa-temp-` account. After it first signs in, so its app user exists, and before its first checkout: read its `users.id` from the preview's database inside a read-only transaction, with that database's URL set explicitly (`psql "$DATABASE_URL" -c "BEGIN READ ONLY; SELECT id FROM users WHERE email = '<its email>'; ROLLBACK;"`); create its TEST-mode Stripe customer on a test clock with `metadata.user_id` set to that id; and wait until the app's own query, `stripe customers search --query "metadata['user_id']:'<id>'"` in test mode, returns exactly that customer, since Stripe's search can lag a new customer by about a minute. If it never does, skip step 18. The app reuses that customer only while the account has no `stripe_customers` row and exactly one customer matches; otherwise it uses the mapped customer, refuses several matches, or creates a customer without a test clock. Skip step 18 when no such customer exists.
**Execution modes:** Human in full. Agent modes can execute A–B and app-side reads; hosted billing state changes are marked `⚠ human/PW`, and card entry is human-only. Required Playwright covers both pricing CTAs through the Stripe-origin redirect boundary and separately proves genuine Stripe-triggered annual/trial objects through success sync, persistence, and entitlement. It does not complete the exact application-created Session. The uninterrupted hosted journeys (`stripe-hosted-*.spec.ts`: trial start, paid checkout, trial add-card and portal cancellation) run only as daily/manual observational compatibility probes because Stripe owns the markup and documents UI automation as unsupported; they are not merge gates or substitutes for this human procedure. Production post-deploy smoke runs **Section A only**.
**Estimated time:** 15 min (A+B+D ≈ 8 min; C adds hosted-checkout time)
**Promotion gate:** yes
**Promoted to:** — (overlaps `pricing-unauthenticated.spec.ts`, `subscribe.spec.ts`, required `checkout-redirect.spec.ts`/`checkout-success-provider.spec.ts`, and observational `stripe-hosted-*.spec.ts`; this procedure adds the gate-redirect, cancel-banner, portal round-trip, and supported human hosted-Checkout proof)

Known environment quirk (not a bug): in Clerk development mode, the redirect back from Stripe Checkout can land on a sign-in screen on dev/preview — `docs/architecture/environments.md`.

A promotion whose only billing change is a Stripe API version that meets the four conditions in [QA method](method.md#when-procedures-run) item 2 runs only Section A and steps 13–15.

On the dev preview, run every step at the `dev` branch alias, the `naltrexone-university-git-dev-….vercel.app` address in the latest `dev` deployment's domains, never at a deployment's own address. The app builds Stripe's success, cancel, add-card and portal return URLs from `NEXT_PUBLIC_APP_URL`, which on the dev preview is that alias, and each `vercel.app` address keeps its own Clerk sign-in. So a checkout started elsewhere returns to the alias, where the paying account may not be signed in: the success page then asks for sign-in, or refuses the purchase as another account's.

---

## Section A — Signed out (production-safe)

| # | Action | Expected |
|---|--------|----------|
| 1 | Go to `/pricing` signed out | Plans render with prices; trial framing present; legal links (`/terms`, `/privacy`) visible |
| 2 | Inspect the monthly CTA | Href is `/sign-up?redirect_url=%2Fpricing%3Fplan%3Dmonthly` (plan survives the auth round-trip) |
| 3 | Click it | Clerk sign-up form renders (do not create an account on production) |
| 4 | Visit `/app/dashboard` and `/app/billing` signed out | Each sends you to sign-in with its own return destination. No app shell appears. |

## Section B — Signed in, not entitled (the gate)

| # | Action | Expected |
|---|--------|----------|
| 5 | As a non-entitled user, go to `/app/dashboard` | Redirected to `/pricing?reason=subscription_required`; pricing shows the reason banner, not the app shell |
| 6 | Try `/app/practice`, `/app/bookmarks` and `/app/billing` directly | Same redirect — the gate covers every `/app/*` route |
| 7 | On `/pricing`, confirm plan CTAs are actionable | **Start 7-day free trial** for a first-timer, or **Subscribe monthly** / **Subscribe annual** for a user no longer trial-eligible (never the "already subscribed" state) |

## Section C — Trial and checkout lifecycle (test mode)

| # | Action | Expected |
|---|--------|----------|
| 8 | ⚠ As a first-timer, press **Start 7-day free trial**, review the consent dialog, check the unchecked renewal opt-in, and press **Start free trial** | The dialog says **At least 7 full days free, until** a date and time in UTC, Eastern and Pacific, a little over eight days ahead, and gives the same time for the first charge and the last moment to cancel (DEBT-414 F19b). Its **Start free trial** does nothing until the opt-in is checked (DEBT-414 F03); then hosted Stripe Checkout opens, shows about 8 days free, and **no card is required** for the trial path |
| 9 | ⚠ Accept the hosted Terms/Privacy checkbox and press the hosted start-trial/subscribe/continue button | Land on `/checkout/success` with the trial-started heading, then forwarded to `/app/dashboard` |
| 9a | Go to Billing during the trial. Open **Manage in Stripe** and check Wallet and the plan. Return to Billing, open **Cancel subscription**, then go back without confirming | No card change is offered in either part of the portal. The direct action opens **Review your changes** for this trial. The trial and its end are unchanged. Return to the trial banner for step 10. |
| 10 | Check the app shell, then press **Add a card to keep access** | Trial banner shows the full days remaining and the button, which opens the add-card consent dialog: the plan's terms in bold, naming the same trial end as step 8, and an unchecked renewal opt-in; **Add a card** does nothing until the opt-in is checked (DEBT-414 F03b). Press **Cancel** to close it |
| 10a | ⚠ human: Press **Add a card to keep access** again, check the opt-in, press **Add a card**, and save test card `4242 4242 4242 4242` with any future expiry and any three-digit CVC | Stripe's page displays your email without asking you to type it. Returned to `/app/billing`, which says Stripe is confirming the card until the `checkout.session.completed` webhook is delivered. After a refresh it says **Your card is saved.** and states the renewal. The Stripe test Dashboard shows that card as the trial subscription's default payment method, and the banner states the renewal instead of offering **Add a card** (BUG-308) |
| 11 | ⚠ As the prior-subscriber who is non-entitled now (Preconditions), start a paid checkout and **cancel** from the Stripe page | Returned to `/pricing?checkout=cancel` with the cancel banner; user remains non-entitled |
| 11a | ⚠ With that prior-subscriber, start a paid checkout again and, before paying or canceling, read the payment options on the Stripe page | Only card entry is offered, with Apple Pay or Google Pay if the browser supports them, and Link's **Save my information** box may sit under the card form, since test mode has Link on (live mode has it off). No Cash App Pay, Amazon Pay, Klarna or other method appears, although test mode keeps them enabled (BUG-385). Cancel from the Stripe page |
| 12 | ⚠ human: With that prior-subscriber, start a paid checkout and pay with test card `4242 4242 4242 4242`, any future expiry, and any three-digit CVC | `/checkout/success` syncs entitlement; `/app/dashboard` loads without the trial banner |
| 12a | Read that new subscription in Stripe's test-mode Dashboard or with a read-only test-mode retrieve, re-reading for up to two minutes while its webhook arrives (BUG-385) | `payment_settings.payment_method_types` reads `['card']`, set by the webhook once it stored the subscription |

## Section D — Subscribed states and portal round-trip

| # | Action | Expected |
|---|--------|----------|
| 13 | As a subscribed user, go to `/pricing` | **"You're already subscribed"** with **Go to Dashboard** → lands on `/app/dashboard` |
| 14 | Sign out, follow the Billing link and sign back in as the subscriber. On the preview use the alias's `/app/billing` path. Refresh and check it at desktop and 390×844. | You return to Billing. The plan and status match Stripe TEST. Both **Manage in Stripe** and **Cancel subscription** are reachable by keyboard and touch, with no overflow. The mail link opens a message to support. Visiting and refreshing leave the subscription unchanged. |
| 15 | Press **Manage in Stripe** | Stripe Billing Portal (test mode) opens |
| 15a | ⚠ As a paid subscriber, in the portal open **Wallet**, press **Add payment method** and read the options, then go back without saving | Only card entry is offered, with Apple Pay or Google Pay if the browser supports them, and Link's **Save my information for faster checkout** box may sit under the card form, since test mode has Link on (live mode has it off). No Cash App Pay, Amazon Pay, Klarna or other method appears, although test mode keeps them enabled (BUG-385). The portal's opening and cancellation steps pass whatever it offers, so only this step shows it |
| 16 | ⚠ Return to Billing, Tab to **Cancel subscription** and press Enter. Check the correct plan and end date, go back without confirming, and open review again. Leave the optional reason blank, confirm **Cancel plan** and return to Billing. | Each visit goes directly to **Review your changes**. Leaving the first review leaves renewal unchanged. After confirmation verify in Stripe TEST that only this subscription ends at its original period end. Verify the signed update in [Webhook outcomes](#webhook-outcomes-agent-read-only), then refresh Billing. **Cancellation scheduled** replaces the direct action, management and email remain, and the dashboard still opens. Check the date, access and mobile layout. |
| 17 | ⚠ Use **Manage in Stripe**, open the plan under **Active plans**, then **Reactivate plan** and confirm. | Verify renewal is restored in Stripe. Check this second event in [Webhook outcomes](#webhook-outcomes-agent-read-only), then refresh Billing. The banner clears and the direct action returns. |
| 18 | ⚠ Optional deep variant | Drive a subscription to `past_due` with a Stripe test clock + failing card (recipe: attach the customer to a test clock **before** creating the subscription; start its trial, since a first checkout is always one, and save test card `4000 0000 0000 0341` through **Add a card to keep access** — it attaches but its charges fail; advance the clock between one and 24 hours past the trial's end, since Stripe finalizes and charges a subscription invoice about an hour after creating it and a longer advance can exhaust its retries, and wait for it to leave the advancing state; poll the subscription until `status = past_due`; allow webhook delivery to sync the app before checking): while its recorded period end is still in the future, the app shell shows the `PastDueBanner` ("Your payment failed…") and access continues. The app compares that period end with real time, which a test clock cannot advance, so the unit test `returns false for pastDue with expired period` (`src/domain/services/entitlement.test.ts`) proves instead that the same status is not entitled at or after period end |

## Webhook outcomes (agent, read-only)

The screens cannot show whether the app processed Stripe's webhook. Stripe creates the subscription and saves the card even when the app's handler fails, so the steps above passed on the preview while every consent write failed (BUG-382). After steps 9, 10a and 12, read the database that the app under test uses inside a read-only transaction, with its URL set explicitly, and check that:

- the step's `checkout.session.completed` event (the Stripe test dashboard or `stripe events list --type checkout.session.completed` gives its ID) has `processed_at` set and no `error` in `stripe_events`;
- `renewal_consent_records` holds a row for the step's Checkout Session: `consent_source = 'stripe_checkout'` with that `checkout_session_id` after steps 9 and 12, and `consent_source = 'stripe_setup'` with that `setup_session_id` after step 10a;
- `renewal_notice_deliveries` holds the `acknowledgment` row for that consent record.

For steps 16 and 17, reconciliation can also change the banner. Check each [subscription update](https://docs.stripe.com/billing/subscriptions/cancel) separately.

- In Stripe TEST, find the `customer.subscription.updated` event for the subscription and action just taken. Compare `data.previous_attributes` with `data.object`. Step 16 sets `cancel_at` to the original period end or turns on `cancel_at_period_end`. Step 17 removes the scheduled stop. Check the same subscription and unchanged period end both times.
- In a read-only transaction on the same explicit database target, match that event ID and type in `stripe_events`. Require `processed_at` set and `error` null. Record each result without identifiers. Restore renewal in step 17 even if the first check fails.

For all five steps, delivery can trail the screen. Recheck for up to five minutes per step. The step fails if its event is stored with an `error`, or if the processed event or any required row is still missing after five minutes, even when its screen passed.

Never resend a failed event to make a step pass. A resent card save re-checks the account's billing, and the handler detaches the saved card once the account has no subscription, its subscription, plan or Stripe customer differs from the ones the card was saved for, its subscription is no longer entitled, or a cancellation is scheduled (`endTrialPaymentMethodSetup` in `src/adapters/controllers/stripe-webhook-controller.ts`). Record the failure instead.

## Visual checks

- [ ] Reason and checkout banners use semantic status tokens (no raw palette) — `docs/design-system/pattern-registry.md` feedback patterns
- [ ] Cancellation banner uses semantic warning tokens — a judgment check: the machine layer (`theme-token-regression`) polices raw buttons, undocumented opacity, and focus rings, not banner tone
- [ ] Pricing legal-consent links carry the canonical focus ring — `docs/design-system/standards.md` §3
- [ ] `/pricing` at 390×844: plan cards stack without overflow; CTAs full-width tappable

A Stripe-version run that runs only Section A and steps 13–15 does the last two checks. It never shows the reason, checkout or cancellation banners, and a change that qualifies for that run alters no screen ([QA method](method.md#when-procedures-run) item 2).

## Evidence

Capture step 5 (reason banner), step 10 (trial banner), step 14 (both actions) and step 16 (scheduled cancellation). A Stripe-version run that runs only Section A and steps 13–15 takes step 14 (plan and status on `/app/billing`) and step 15 (the Stripe portal open) instead. Attach representative screenshots to the pull request or the run's report.

## On failure

Entitlement-gate failures (steps 4–6) are **security findings** — file a bug record in `docs/records/` as `BUG-NNN` at elevated priority. Stripe-flow failures: capture the Stripe test-dashboard event log alongside the UI evidence before filing. A scheduled hosted-smoke failure is compatibility evidence to investigate, not permission to waive a genuinely required red check and not a veto on an unrelated pull request.
