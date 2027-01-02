# ADR-027: Free Trial, Renewal Consent and Renewal Notices

**Status:** Proposed (amended 2027-01-01) pending licensed review of the [brief for counsel and the tax adviser](../business/legal-review.md). These engineering decisions make no claim of legal compliance.
**Date:** 2026-10-12, recording decisions of 2026-06-06 to 2026-10-19
**Decision Makers:** The owner, who confirmed the no-card trial on 2026-06-06 (DEBT-410), chose Resend on 2026-08-04, deferred price-change machinery on 2026-08-06, authorized the DEBT-414 remediation (F01–F07, F15) on 2026-09-27, delegated the consent-copy and card-only decisions on 2026-09-28 and 2026-10-03, chose an operator script for requeueing a quarantined notice on 2026-10-17 (DEBT-414 F23), and approved the 39-day reminder start on 2026-10-19. ADR-023 moved decisions out of records, so they are recorded here.
**Depends On:** ADR-005 (Payment Boundary), ADR-014 (Stripe Eager Sync on Checkout Success), ADR-017 (Webhook Processing Lifecycle), ADR-026 (Error Monitoring with Sentry)

---

## Context

- **The offer.** Pro Monthly costs $29 a month and Pro Annual $199 a year. Both renew automatically until cancelled ([Terms](../policies/legal/terms-of-service.md) §4). Stripe hosted Checkout takes payment, and the Stripe billing portal handles cancellation (ADR-005).
- **Automatic renewal is regulated.** DEBT-414's non-lawyer review (2026-09-16) cites ROSCA and state automatic-renewal statutes, among them California, New York, Vermont and Colorado. It lists their duties: disclosure before billing, express consent, a retainable acknowledgment, evidence retention, annual notices inside set windows, and simple online cancellation. That record states it is not legal advice.
- **Stripe fixes some mechanics.** Hosted Checkout supports only legacy free trials (`subscription_data.trial_period_days` or `trial_end`). This app used the day count until DEBT-414 F19b and now sends the exact end. Stripe's newer trial offers cannot be used with Checkout (DEBT-410, quoting Stripe's documentation). The portal schedules a cancellation by setting `cancel_at`, and leaves `cancel_at_period_end` false (DEBT-414 F04).
- **A missed notice must reach a person.** The owner runs the product alone, and a log line reaches nobody (ADR-026).

## Decision

1. **A trial of at least seven full days on a first checkout only (decided 2026-06-06; built behind a flag 2026-06-09, #409; flag removed 2026-06-11, #418; exact end 2026-12-24, DEBT-414 F19b).**
   - The buyer sees the exact time the trial ends before agreeing, and Stripe is given that same time. The [2026-12-24 amendment](#amendment--2026-12-24-the-trials-exact-end) says how the end is chosen and proven.
   - `CreateCheckoutSessionUseCase` offers a trial only when the user has no subscription row (`src/application/use-cases/create-checkout-session.ts`). A lapsed trial leaves a row, so it blocks a second trial. An unexpired blocking subscription refuses checkout with `ALREADY_SUBSCRIBED` ([R10](../product/business-rules.md)).
   - Checkout also refuses an offer whose displayed trial, trial end or disclosure version no longer matches (`expectedOffer`). The buyer is shown the current offer and asked again.
   - Reasons (DEBT-410 D1, D9): seven days suits buyers working to an exam deadline, and the existing per-user subscription row already enforces one trial.
2. **No card to start, and no charge without one (2026-06-06).**
   - Trial sessions set `payment_method_collection: 'if_required'` and `trial_settings.end_behavior.missing_payment_method: 'cancel'` (`src/adapters/gateways/stripe/stripe-checkout-sessions.ts`).
   - Reasons (DEBT-410 D2, D4): a card wall cuts trial starts, and the owner chose "try free, enter a card only to continue". `cancel` is the value Stripe's Checkout guide shows in code, and it reuses the existing deletion handling.
   - The app's acknowledgment is the trial notice, with the cancellation link the card networks ask for. The webhook queues it and dispatches it when the trial starts (decision 6), so it normally goes out at least seven days before the trial ends. Decision 8 says which failed sends are retried; a retried one arrives later. DEBT-410 D8 had left the notice to Stripe's trial-ending email. That email has been off since 2026-11-25, because its links let a trial add a card outside decision 3's flow (BUG-384). The [review of trial thresholds](../business/legal-review.md#q1-does-the-buyer-assent-to-renewal) covers California and New York.
3. **A trial gains its first card only through the add-card flow (2026-08-06, #742; hardened 2026-09-28 and 2026-10-03).**
   - `CreateTrialPaymentMethodSetupSessionUseCase` opens a Stripe setup-mode Session for an unexpired trial. The Session requires Terms consent, offers only cards (`allowed_payment_method_types: ['card']`, BUG-310), carries signed metadata, and names no customer.
   - The webhook attaches the card and makes it the subscription's default only after the Session matches its pending operation, Stripe reports a succeeded card setup, and Stripe still holds the trial the learner agreed to ([amendment](#amendment--2026-12-24-the-trials-exact-end)).
   - The portal's trial profile turns payment-method updates off (`stripe-portal-configurations.ts`, F05). `CheckTrialSavedCardUseCase` then knows a trial has a card exactly when this flow saved one (BUG-308).
   - The daily job prunes abandoned setup operations 30 days after they expire.
   - Reasons: DEBT-414 §5 at `34d9aea0` rejected the generic portal as the consent step. A Session that names the customer lets Stripe attach the card before our checks run. F05 found that the portal let a trial convert to paid without a consent record. BUG-310 found non-card methods on a flow whose consent says "card".
4. **Consent is a separate, unchecked opt-in to the stated terms (Terms checkbox 2026-08-06, #742; opt-in and policy 2026-09-28).**
   - Checkout requires Stripe's Terms checkbox (`consent_collection`). Both checkout and the trial add-card dialog add an unchecked native checkbox, labelled with the offer's renewal statement. The billing controller refuses a submission without `renewalOptIn: true`.
   - Each consent text quotes the Terms' cancellation and refund policy (`CANCELLATION_AND_REFUND_POLICY`, F15). Checkout texts are registered by version in `lib/checkout-disclosures.ts` and reach Stripe as a SHA-256. The webhook records consent only if the hash matches the registered text.
   - Reasons: F03 cites Vermont's separate opt-in, and one opt-in for every offer was judged simpler and stricter. F15 found that the policy was missing next to consent.
   - A change to consent text or its version changes consent evidence, so it merges only on the owner's explicit instruction (DEBT-478).
5. **Consent evidence is kept for three years, or one year after termination if that is later (2026-08-06, #743; in production 2026-08-07 through #747).**
   - Only the Stripe webhook writes `renewal_consent_records` (`db/schema.ts`, `RecordRenewalConsentUseCase`). A record holds a SHA-256 consumer reference; the Stripe customer, subscription and Session identifiers; the plan, amount, frequency, trial end, and cancellation deadline and method; the exact disclosure text and version; the Terms version and hash; and the source and acceptance time.
   - Retention runs to the later of the two dates. The webhook and the daily reconcile start the termination clock.
   - Each stamps the time it observes the termination (2026-12-10, BUG-386). It does not use the event's creation time: an older event processed after the cancellation would start the clock early, and a record could be deleted before its floor. Nor does it use Stripe's `ended_at`, which would add a field to move a floor counted in years by a delivery's lag. A late observation only keeps a record longer.
   - After each Stripe webhook, `PruneRenewalConsentsUseCase` deletes up to 100 terminated records whose retention has run out. Account deletion clears the user reference (`onDelete: 'set null'`) and keeps the record.
   - Reason: DEBT-414's 2026-09-16 legal matrix read California § 17602 as requiring verification for three years, or one year after termination, whichever is longer.
6. **An acknowledgment is queued with the consent (2026-08-07, #746; links 2026-10-01).**
   - The webhook queues the acknowledgment in the transaction that records consent, then dispatches it. The daily job retries a row that is still queued.
   - It states the accepted terms, the price, the trial end, the cancellation deadline and method, and the policy. It links Billing, support, Terms and Privacy (`send-renewal-acknowledgment.ts`).
   - Reason (DEBT-414 §7 at `34d9aea0`): a failure after consent must not leave consent without an acknowledgment, and a retry must not send it twice.
7. **Renewal notices start at 39 days before renewal and stop at 30, for both plans (39-day start approved 2026-10-19, replacing the 35-day start approved 2026-09-27; monthly from 2026-09-28).**
   - An annual plan gets an `annual_reminder` and a `renewal_notice`. A monthly plan gets an `anniversary_reminder` before the renewal that carries service past each twelve-month mark (`nextAnniversaryRenewalAt`).
   - The cron is scheduled for 09:00 UTC (`vercel.json`). The 09:00–10:00 UTC start window applied on Hobby (see the 2026-12-28 amendment for Pro). It selects active, renewing subscriptions 39 days out, and retries daily down to `RENEWAL_NOTICE_MINIMUM_DAYS = 30` (`src/adapters/jobs/send-due-renewal-notices.ts`; the constant is in `src/application/shared/renewal-notice-schedule.ts`).
   - Each notice says the plan renews unless cancelled. It gives the cutoff in UTC, Eastern and Pacific time, and links cancellation (F06).
   - Reasons: F01 found the earlier 15–45-day window too early or too late for some states. The reviewed first-reminder provisions overlap at 30–40 days; Massachusetts needs separate F19 work, as detailed below. F02 cites Colorado and Connecticut for yearly reminders on monthly plans.
   - Each notice kind has its own disclosure version (`ANNUAL_RENEWAL_NOTICE_VERSION` and `MONTHLY_ANNIVERSARY_NOTICE_VERSION` in `lib/pricing-data.ts`), separate from checkout's `disclosureVersion`. A scheduled notice is deduplicated on its version, so a shared bump would schedule a second notice for a renewal that already has one (DEBT-478).
8. **Delivery is durable, is never repeated while the outcome is unknown, and is revalidated before sending (2026-08-07, #744; revalidation 2026-09-27; delivery evidence 2026-09-30, #1262).**
   - Resend sends the email (`src/adapters/gateways/resend-transactional-email-gateway.ts`). Without `RESEND_API_KEY`, rows stay queued.
   - Each row has an immutable payload, its hash, and a provider idempotency key derived from the row's ID. Dispatch claims the row before it sends.
   - A rate-limit or quota error retries with backoff, from 15 minutes up to 24 hours. A terminal error stops. An ambiguous result, or a claim stale for 15 minutes, becomes `outcome_unknown` and is never resent automatically, because Resend keeps an idempotency key for only 24 hours (DEBT-414 §7 at `34d9aea0`).
   - `RequeueRenewalNoticeDeliveryUseCase` needs an operator, a reason and the attempt count inspected before checking the provider. It rejects evidence for an older attempt, and records the prior count in new audit entries. For an unknown outcome, it also needs confirmation that nothing was sent. An operator runs it with `pnpm notice:requeue` (`scripts/operations/requeue-renewal-notice.ts`, 2026-10-18, DEBT-414 F23).
   - Before sending, dispatch supersedes a scheduled notice whose subscription is gone, inactive or cancelling, or is now on another plan or renewal date, or whose account email has changed. It refuses a reminder past its 30-day cutoff (F07).
   - Each send carries its row's ID as a Resend tag, the same on every attempt (2026-12-22, DEBT-414 F21). A stored email ID takes precedence. A tag can settle a previously claimed row whose email ID is still missing, even after a lost response. Dispatch keeps that report. An older email whose ID was lost can therefore stop a retry after a wrong no-send confirmation. That failure alerts.
   - Requeue keeps the ID it clears. After a requeue, a tagged failure on another email or after a refusal leaves the outcome and any scheduled retry intact. The audit also keeps that failed ID. Later reports on audited IDs cannot settle a notice, and Resend returning one again fails the attempt and alerts. For older builds and missing reports, follow [the recovery guide](../guides/operations/requeue-renewal-notice.md#rollback-and-recovery).
   - Provider acceptance is stored as `accepted`, not `delivered`. Signed Resend webhooks record delivery or failure (`RecordRenewalNoticeProviderOutcomeUseCase`). A missed deadline, a refused late notice, an unknown outcome or an actionable terminal failure raises an [operational alert](../architecture/observability.md#operational-alerts).
9. **A scheduled cancellation keeps access to period end and stops notices ([R11](../product/business-rules.md); 2026-09-28).**
   - Both portal profiles cancel `at_period_end` with no proration. Plan changes stay off while existing-subscriber price changes are frozen (owner, 2026-08-06).
   - `stripeSubscriptionEndsByPeriodEnd` treats a `cancel_at` at or before period end as a scheduled cancellation. All three subscription writers use it (F04). Selection and revalidation then skip that subscription.
   - Email to support is a second cancellation channel (Terms §4).

## Timing refinement: 39 days (approved 2026-10-19)

Move the first selection for annual and monthly anniversary reminders from 35 to 39 elapsed days before renewal; retain the 30-day dispatch cutoff. The owner approved 35 on 2026-09-27 and this 39-day start on 2026-10-19. It adds four days to the maximum recovery interval (nine instead of five), while keeping a one-day margin inside the strictest reviewed 40-day upper limit. Colorado's text does not say how days are counted; 39 elapsed days stays within 40 local calendar days in every US time zone, even across a daylight-saving change, while 40 elapsed days could exceed it. Actual recovery time is shorter when selection, provider acceptance or failure detection is delayed.

The 30–40-day overlap is for the reviewed first annual reminder, not nationwide compliance. The source provisions have different term thresholds and cancellation-deadline anchors:

| Jurisdiction and primary text | Notice interval and relevant scope |
| --- | --- |
| [Colorado § 6-1-732(4)(b), 2026 code](https://olls.info/crs/crs2026-title-06.htm) | 25–40 days before the first automatic renewal and later annual renewals; shorter terms use the renewal extending continuous service beyond twelve months and each subsequent twelve-month period. |
| [Vermont § 2454a(a)(3)(A)](https://legislature.vermont.gov/statutes/section/09/063/02454a) | 30–60 days before the earliest renewal, termination or cancellation deadline; initial term at least one year and renewal longer than one month. |
| [Illinois 815 ILCS 601/10(b)](https://ilga.gov/legislation/ilcs/fulltext?DocName=081506010K10) | 30–60 days before the cancellation deadline; term at least twelve months and renewal longer than one month. |
| [Delaware § 2734(b)](https://delcode.delaware.gov/title6/c027/sc04/index.html) | 30–60 days before the cancellation deadline; renewal longer than one month extends the contract beyond twelve months. |
| [Georgia § 13-12-3(a), official code PDF, pp. 163–164](https://www.legis.ga.gov/api/document/docs/default-source/joint-features-document-library/t13-(v11)-pdf.pdf) | 30–60 days before the cancellation deadline; term at least twelve months and renewal longer than one month. |
| [Hawaii § 481-9.5(b)](https://data.capitol.hawaii.gov/hrscurrent/Vol11_Ch0476-0490/HRS0481/HRS_0481-0009_0005.htm) | 30–60 days before the cancellation-response deadline; term at least twelve months and renewal longer than one month. |
| [California § 17602(b)(2), chaptered AB 2863 text](https://legiscan.com/CA/text/AB2863/id/3022400) | 15–45 days before renewal for an initial term of at least one year. The amended section applies to contracts entered, amended or extended on or after July 1, 2025. The linked page reproduces the enacted text; the official LegInfo endpoint blocked this audit. |
| [New York GBL § 527-a(1)(f)](https://www.nysenate.gov/legislation/laws/GBS/527-A) | 15–45 days before the cancellation deadline; initial paid term at least one year, renewing for at least six paid months. |
| [D.C. § 28A-203(b)](https://code.dccouncil.gov/us/dc/council/code/sections/28A-203) | 30–60 days before the cancellation deadline for qualifying annual contracts; emailed notices also need active cancellation links. |
| [North Carolina § 75-41(a)(3)](https://www3.ncleg.gov/EnactedLegislation/Statutes/HTML/BySection/Chapter_75/GS_75-41.html) | 15–45 days before renewal when the renewal exceeds sixty days. |
| [Connecticut § 42-158ff(d), effective July 1, 2026](https://www.cga.ct.gov/2026/sup/chap_742d.htm) | An annual reminder for automatic renewal and continuous service, including monthly agreements; it does not supply the 30–40-day numerical window. |

The application uses the renewal instant as its cancellation deadline. Different contractual deadlines would require changing that anchor. This timing proposal does not resolve applicability, notice content/medium or the separate Massachusetts obligation: [940 CMR 38.05(4)](https://www.mass.gov/doc/940-cmr-38-unfair-and-deceptive-fees/download) requires a notice 5–30 calendar days before the cancellation deadline for negative options longer than 31 days. DEBT-414 F19a retains that separate second-notice work.

[Resend retains idempotency keys for 24 hours and replays the prior response](https://resend.com/docs/dashboard/emails/idempotency-keys). Extra recovery time helps an accepted-but-failed send wait for expiry and still be retried before cutoff. It does not authorize retrying an unknown outcome without no-send evidence. A 25-hour wait is a conservative operational buffer, not a provider requirement.

[Vercel's Hobby cron timing is an hour-wide start window](https://vercel.com/docs/cron-jobs/usage-and-pricing); [cron is best effort and failed invocations are not automatically retried](https://vercel.com/docs/cron-jobs/manage-cron-jobs). On Hobby the daily 09:00 schedule could not promise an exact send time or nine recovery days. With ordinary daily starts, selection could lag eligibility by almost 25 hours. Missed invocations, backlog and runtime add delay on either plan. Earlier eligibility reduces that exposure without changing the refusal cutoff.

Rejected alternatives: retain 35 (valid within the reviewed overlap, but sacrifices four available recovery days); start at 40 (maximizes the interval but puts the first send on the upper boundary with no calendar-day margin); start at 30 (no recovery margin). Keep notice identities, disclosure versions, immutable payloads and deduplication unchanged, so a reminder already queued for the same renewal is not scheduled a second time.

## Consequences

### Positive

1. Every path to a paid subscription, a trial's first card included, takes an explicit opt-in to versioned text and keeps it as evidence.
2. A notice states the facts as they stand when it is sent, or it is not sent.
3. A notice that is missed, refused as late, in doubt or in actionable terminal failure raises an operator alert. An uncertain send is held, not repeated.

### Negative

1. Trial eligibility is per account, because deleting an account deletes its subscription row. The Terms' one-trial-per-person limit is therefore contractual, not technical, and §4 says so: it forbids a second account for a second trial as a breach of §2.
2. Notices and the acknowledgment go to our stored copy of the account email, which can lag Clerk (DEBT-511).
3. Notices state the configured plan amount and select subscriptions by the configured price ID. A price change would therefore misstate or skip notices (DEBT-501).
4. A card added in the trial's last minute or later is never applied. Once its setup completes, it is detached and nothing is charged; bounding the setup's expiry was declined (DEBT-501 item 4, 2026-11-15).
5. Delivery evidence depends on the signed Resend webhook; a notice stays `accepted` until its report arrives (DEBT-414 F07).
6. Requeueing a quarantined notice is a manual operator step: `pnpm notice:requeue`, run against production behind the explicit database-target check, after checking Resend ([the requeue guide](../guides/operations/requeue-renewal-notice.md); DEBT-414 F23, 2026-10-18). There is no in-app surface for it.

### Mitigations

- Once cancellation is scheduled, the app hides the add-card dialog and rechecks at completion, so no consent is recorded for a renewal that will not happen (F22, shipped with BUG-364). Two fixes are decided but not built: DEBT-511 will read the verified address from Clerk before sending (2026-10-07), and DEBT-501 will store each subscription's plan and amount, and select and word notices by them (2026-10-10). Until then, [the price ID rule](../architecture/environments.md#stripe-price-id-rule) forbids changing a price ID while there are subscribers.
- The daily job re-checks deadlines after every dispatch, so an alert recurs while a gap stands.
- Price-change machinery is deferred, and no existing subscriber's price may change until it ships (owner, 2026-08-06). The `material_change` and `fee_change` notice kinds exist, but nothing schedules them.

## Open Questions (counsel review)

The [brief](../business/legal-review.md) covers Q1–Q8. The [owner checklist](../business/README.md) says who decides each question and when.

## Alternatives Rejected

- **A card to start a trial.** A card wall cuts trial starts, and the owner chose "try free, enter a card only to continue" (DEBT-410 D2, D4).
- **Stripe's newer trial offers.** Hosted Checkout cannot use them (DEBT-410).
- **The generic billing portal for a trial's first card.** DEBT-414 §5 at `34d9aea0` rejected it as the consent step, and F05 found it let a trial convert to paid without a consent record.
- **A setup Session that names the customer.** Stripe would attach the card before the app's checks run.
- **A 15–45-day notice window.** F01 found it too early or too late for some states.
- **Resending a notice whose outcome is unknown.** Resend keeps an idempotency key for only 24 hours, so a resend could deliver a second notice (DEBT-414 §7 at `34d9aea0`).

## Compliance

- R10, R11, R32 and R37 in [the business rules](../product/business-rules.md) name the tests that prove them, and `tests/rule-to-test-register.test.ts` fails when a named test is missing.
- The webhook records consent only when the Session's disclosure hash matches the text registered for its version and, for a trial, the end Stripe ran it to.
- A missed notice deadline, a refused late notice, an unknown outcome or an actionable terminal failure raises an operational alert, and the daily job re-checks deadlines after every dispatch.

## References

- [Business rules](../product/business-rules.md): R10, R11, R32, R37
- [Terms of Service](../policies/legal/terms-of-service.md) §4, and the [Privacy Policy](../policies/legal/privacy-policy.md) retention table
- [Observability](../architecture/observability.md#operational-alerts) and the [Stripe integration](../architecture/integrations/stripe.md)
- `src/application/use-cases/` (checkout, trial setup, consent, acknowledgment and notice use cases), `src/adapters/jobs/send-due-renewal-notices.ts`, `db/schema.ts`

## Amendment — 2026-12-23

The [legal and tax brief](../business/legal-review.md) takes over from issue #902. It includes Wisconsin business contracts (F20), the Massachusetts receipt and medium questions (F19c and F19d), missed notices (F01 and F07), the monthly anniversary (F02), email cancellation (F04) and intellectual property (Q8). The timing table above remains the engineering reference. Its windows do not decide who is covered.

The owner already authorized the second annual notice and dated trial disclosures (DEBT-414 F19a and F19b). [940 CMR 38.05(1)(d)–(e)](https://www.mass.gov/doc/940-cmr-38-unfair-and-deceptive-fees/download) (read 2026-12-23) specifies calendar dates. The zone is a product choice. Neither build waits for a coverage opinion. Keep the price freeze in place and this ADR Proposed until licensed review.

A missing or unverified disclosure can leave an activated subscription without consent evidence. The December 28 consent decision below addresses detection and recovery. The other limit, a card accepted after the trial had already turned into a paid plan, ended with the next amendment.

## Amendment — 2026-12-24: the trial's exact end

The owner agreed on 2026-12-24 that a trial may run a little over eight days so that every buyer gets seven full ones. This amends decisions 1, 3, 4 and 5 (DEBT-414 F19b). A change to it changes consent evidence, so decision 4's merge rule applies.

1. **The end is fixed when the offer is shown.** `quoteTrialEnd` (`src/domain/services/trial-offer.ts`) adds seven days, Stripe's 24-hour checkout lifetime, two five-minute allowances and 50 minutes for reading the page, then rounds up to a whole minute. It is never on the hour, so it is never midnight in a zone we show. A checkout finished at once gives about eight days and an hour. One finished in its last second still gives more than seven full days.
2. **The copy.** The consent text says “At least 7 full days free, until” that time, in UTC, Eastern and Pacific. The button, the headings and the Terms still say “7-day free trial”, which promises less than the buyer gets.
3. **The server trusts only its own offer.** The page carries the end and an HMAC signature of the whole offer: buyer, plan, price, texts, versions and end. Checkout verifies the signature, requires that the end still leaves seven full days, and otherwise refuses and shows the current offer.
4. **A page belongs to one offer.** An open checkout page is reused only for the same plan, terms and end. When a concurrent request opens a newer page for another offer, this request refuses rather than hand it back ([R32](../product/business-rules.md)).
5. **No trial for a customer Stripe would already charge.** Trial checkout refuses a customer who has a default payment method, since that trial could turn into a paid plan with no card consent.
6. **The evidence names the end and is checked against the trial that ran.** The Session carries the end in its metadata and in the hashed text; the subscription carries it too. The webhook matches the buyer, subscription, plan and text to the offer and checks the price, Terms version and hash, and cancellation method against that trial text version. New Terms need a new trial text version, even when the displayed wording stays the same. Keep the old entry for late completions. The webhook records consent only when those checks pass and Stripe's trial has that same end and lasted at least seven days. Otherwise the trial still starts, no consent is recorded, `trial_consent_unusable` alerts, and no card can be added until support settles it. Without a card the trial ends unpaid.
7. **A card needs the same trial, in time.** The add-card dialog names the plan and end. Setup requires a checkout consent for the same buyer, subscription, plan and trial end. With less than one minute left the app offers no new setup and refuses a late card. When the card arrives, the webhook reads the trial from Stripe. It saves nothing if the trial has ended, been canceled, changed its end or no longer has the one agreed price, and tells the learner on the Billing page, or on Pricing once their access has ended. A card saved in time keeps its consent even if the report comes after the trial has become a paid plan, as long as the plan started at the accepted end and still runs. If the paid plan differs or its price is unknown, the app keeps what the buyer actually agreed to and raises `trial_consent_unusable` so support checks the charge. A refusal is recorded before the card is removed, so a later delivery finishes it and cannot reverse it. If a refused card had been saved on a subscription now past its trial, it may have been charged without consent on record, so `trial_consent_unusable` alerts, even when the learner has replaced that card since. One gap is accepted: the server stops between Stripe setting the card and our note of it, the trial becomes a paid plan before Stripe delivers the event again, and the learner has replaced the card by then. That setup is refused without an alert, though checkout's own consent to the same charge stays on record.
8. **Why the add-card end has no signature.** The buyer, plan and trial end are already on record for the subscription. The server checks the signed-in buyer, the posted plan, text version and end against its own records.

**Proof of the seven days** (Stripe test mode, 2026-12-24). A checkout page lasted 86,399 seconds. Trials finished at once and 60, 5 and 1 seconds before the page expired each started at the moment of the click, and each ended exactly at the time sent. The shortest ran 8.02 days. Attempts 2 and 30 seconds after expiry were refused. Stripe documents no guarantee about a start after expiry, which is why the end includes an allowance and the webhook checks the trial that ran.

**Rejected.**
- *Seven days counted from the click on our page:* checkout time would eat into the promise.
- *A shorter checkout page:* it can expire while a person is filling it in (BUG-343).
- *An offer stored in the database, or a reuse token per open page:* the signature needs neither a table nor a cleanup job.
- *A non-converting trial with a separate paid start:* only needed if the start could not be bounded, and it can.

## Amendment — 2026-12-28

**Decisions 4–6 (DEBT-552).** A subscription can be synchronized by checkout success, a different webhook or reconciliation before the completion arrives. Only the signed subscription Checkout completion can prove acceptance. Verify the checkbox, identities, plan, amount, currency, frequency, Terms version and hash, cancellation method and exact registered disclosure together. Historical inline snapshots must match their registered text. A current offer cannot stand in for a missing one.

The original event time must fall in the initial period. For paid service, the sole subscription item's period must start with service. A later period cannot prove the first deadline. For trials, require the original start and end, even after conversion. The older seven-day offer requires exactly seven days. A dated trial still requires both exact-end markers and the minimum duration.

A failed evidence check leaves subscription synchronization intact and reports the exception. The [daily watch](../architecture/observability.md#operational-alerts) also finds missing Checkout agreements without a webhook, and older agreements with no linked acknowledgment. Checking only the webhook would miss both.

A [resend of the original completion](../architecture/integrations/stripe.md#recovering-checkout-consent) can fill an absent Session for the same locally held subscription, buyer, customer and plan. Lock the event and the subscription writer, recheck the observation version, then save the agreement and queue a single acknowledgment in one transaction. Dispatch follows commit. A processed event never rewrites the subscription. An existing Session is immutable, even if another event ID arrives or the email changes. After a paid renewal the signed offer can still reveal a conflict with that record. The new period supplies no replacement deadline. Give unresolved cases to the owner and counsel for a billing and access decision. Detection and replay make no such decision.

**Decision 7 (DEBT-512).** Production moved to Pro on December 22. The daily 09:00 UTC renewal job now has [per-minute precision](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing). Ordinary starts are less than 24 hours and one minute apart. Keep the 39-day start and 30-day cutoff. A delayed or missed run, a backlog and the five-minute runtime limit can still cost a delivery opportunity. Keep the independent checks for [missed runs and failed deliveries](../architecture/observability.md#operational-alerts) and the [provider checks before a retry](../guides/operations/requeue-renewal-notice.md).

**Decision 9 (DEBT-549, approved by the owner).** Billing offers **Cancel subscription** alongside **Manage in Stripe**. A signed-in subscriber can open [Stripe's cancellation review](https://docs.stripe.com/customer-management/portal-deep-links) directly for the current, renewing trial or paid subscription. The server verifies the subscription and its owner on each request. The customer confirms in Stripe and keeps access through period end. The trial portal still cannot add a card. The general portal and email support remain available. The acknowledgment and notices still link to Billing. Counsel's Q6 questions remain open.

## Amendment — 2027-01-01: whose opt-in it is

**Decisions 1, 3 and 4 (BUG-411).** A browser tab can outlast the person who used it. It can sleep with the renewal opt-in ticked while that person signs out and someone else signs in from another tab. Checkout then took the first person's tick for the second person's. A new trial's offer was already safe, because its signature names the buyer. A paid offer named nobody. The add-card form named the plan, the trial's end and the text version, but no person. Two people can share all three if their trials were offered in the same minute.

Both forms now say whom the page showed them to. The server refuses them from anyone else, as it refuses terms that have changed ([R44](../product/business-rules.md)). If checkout refuses the terms, the page shows the signed-in person the current offer, with the opt-in unticked. The consent text, its version and the stored evidence stay as they were, so decision 4's merge rule does not apply.
