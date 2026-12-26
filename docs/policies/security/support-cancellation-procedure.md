# Support Cancellation Procedure

**Status:** Adopted 2026-09-28 (DEBT-414 F04); § 5 added 2026-11-21 at the owner's delegation (DEBT-414); § 1 steps 3 and 4 aligned with § 3 on 2026-11-22 (#1722 review); § 6 added 2026-12-24 (DEBT-414 F19b)
**Owner:** the support coordinator named in the [information security program](./information-security-program.md)
**Applies to:** requests to cancel a subscription sent to support@addictionboards.com

The Terms of Service offer two ways to cancel: the Billing page, which opens Stripe's Billing portal, and email to support from the address on the account (Terms § 4, "How to cancel"). This procedure makes the email route as dependable as the portal. It also gives a learner who can no longer reach the account's email address a verified way to cancel. Cancellation is never withheld to make a retention offer, and no call or live chat is required.

## 1. Request from the account's email address

A `From` header can be forged, so a matching address alone is not proof (#1179 review).

1. Find the account in Clerk by the sender's address, and its customer in the Stripe Dashboard.
2. Confirm control of the mailbox. Write a **new** message to the account's address, not a reply to the request, asking the learner to reply to confirm the cancellation. Act only on a reply that comes from that mailbox. The request still takes effect as of when it was received (§ 3).
3. In Stripe, cancel the subscription **at the end of the period (or trial) in which the request was received**. If that period has already ended, cancel immediately, not at the end of the new period, and refund in full every charge posted since it ended (§ 3). Do not otherwise cancel immediately unless the learner asks for that.
4. Reply in writing, to the account's address, confirming:
   - that the cancellation is recorded;
   - the date service ends;
   - that access continues until then;
   - that no further charges will be made;
   - any refund made under § 3.

   This reply is the learner's retainable confirmation.
5. Complete these steps within **one business day** of receiving the confirmation.

## 2. Locked-out request from another address

The owner approved the no-charge trial route on 2026-12-23 (DEBT-414 F04). Verification here authorizes cancellation only. It never grants access, changes an address or redirects a refund. Do not disclose account details, the applicable route or a partial match to an unverified sender. Send every unverified sender the same first reply, whatever the account shows: nothing is canceled until a request is verified, a trial without a card ends unpaid, and either set of facts in step 2 verifies a request.

1. Use the subscription and payment history **when the request arrived** (§ 3). If the trial had no card then, check for an unfinished setup or a later attachment before closing the request. Read the setup Session’s ID and status from `trial_payment_method_setup_operations`, because that Session names no customer in Stripe. Escalate either case or any uncertainty under step 5. If Stripe confirms there is no payment method and no setup is pending, schedule nothing in Stripe, because the sender is unverified and nothing can be charged. Email the account address to say that the trial has **not** been canceled, that it ends unpaid, and that adding a card later starts a paid plan after a new renewal consent. If that mailbox replies asking to cancel, follow § 1 steps 3–5. Tell an unverified sender nothing beyond the standard first reply. If they still ask to cancel, escalate under step 5.
2. For a payment method on file, verify **two payment facts**. Ask for the card brand and last four digits plus the applicable event below. Explain both options without hints. Never request a full card number, security code, password or login code. An account address or signup date alone proves nothing (#1179 review).
   - **Prior charge.** Match the card and the date and amount of the latest charge against the Stripe customer.
   - **Trial with a saved card and no prior charge.** Match the card and the date, local hour and time zone when the learner finished adding it. A saved add-card acknowledgment gives the acceptance time in UTC if available. Do not require mailbox access or wait for a charge.
3. For the no-charge card check, match the completed add-card operation and `stripe_setup` consent by setup Session ID, customer and subscription. Match its payment method to the subscription’s renewal card in Stripe. Compare the supplied hour in the stated zone with the creation time of Stripe’s `checkout.session.completed` event for that setup Session. The consent stores that time as `accepted_at`. Signup, an attempted setup and the time the webhook ran cannot substitute.
   - Use the same date and local hour, with no rounding or extra time on either side. A learner can finish just before the hour and Stripe can record completion just after it. That leaves the timing ambiguous. Keep the request open and escalate under step 5. The setup can still have succeeded.
4. On one clear match of both facts, cancel as in § 1 steps 3–4. Send confirmation to **both** the requesting address and the account address. If verification ran past trial end, apply § 1 step 3 to the first charge too. Keep the original receipt time.
5. If proof is missing, ambiguous, disputed or mismatched, keep the request open and escalate immediately to the owner with the original receipt time. This includes uncertain wallet digits, a repeated clock hour and missing setup evidence. Do not cancel until the account’s mailbox confirms or both facts in step 2 match. Those facts are the alternative proof that [the support rule](#support-log-and-refunds) accepts from someone who has lost the mailbox, so do not require account recovery. Accepting any other proof needs the owner to change this procedure and the [security program](./information-security-program.md) first. Once verified, follow step 4 and § 3.

## 3. Timing and charges

- A verified request takes effect as of when it was **received**, not when it was processed.
- If a renewal charge posts after a timely, verified request, refund that charge in full. This is company policy, whatever the law requires in a given state. Counsel has not yet confirmed the legal rule (DEBT-414 is engineering evidence, not legal sign-off), so this procedure does not rest on it (#1179 review).

## 4. Record

For every request, keep a note of:
- when the request was received;
- the sender's address;
- the verification route (the mailbox confirmation, or the two payment facts checked, without recording the facts themselves);
- the action taken in Stripe and when;
- when the confirmation was sent.

Keep these notes for as long as renewal-consent evidence is kept (at least three years).

## 5. Coverage

- The support coordinator covers the mailbox.
- An always-on auto-reply, turned on before the first live sale (DEBT-414), acknowledges every message and links the Billing page, where a learner can cancel at once.
- While the coordinator is away, § 1's one-business-day step waits for their return. § 3 still dates a verified request from when it was received.

## 6. A trial whose consent record does not match

The app requires a checkout consent for the same buyer, subscription, plan and trial end before a learner can add a card. Without a card, the trial ends unpaid and nothing is owed. `trial_consent_unusable` can mean the checkout evidence failed verification, a refused card may already have been charged, or the paid plan differs from the agreement or has an unknown price. In that last case the app keeps the original agreement. Compare the actual charge with the plan and amount the buyer accepted. A record for another plan does not cover the charge.

1. **Stop.** In Stripe, check that the subscription and its customer have no payment method. If there is one, and no matching consent, make sure it cannot be charged, and tell the owner. While the trial still runs, schedule cancellation at its end. Once the end has passed, cancel immediately, even if no charge has posted: the first one posts about an hour later, and canceling [stops Stripe collecting the unpaid invoice](https://docs.stripe.com/billing/subscriptions/cancel).
2. **Refund.** If a charge has already posted without a matching consent, cancel the subscription immediately, if step 1 has not, and refund the charge in full.
3. **Restore access.** Do not write a consent record by hand, and do not move the trial's end to make it match. If the learner wants to keep studying, let the trial end and have them subscribe from the pricing page, which records a new consent. If they lost trial days through our fault, the owner decides on a remedy.
4. Reply to the account's address with what happened and what was refunded, and log it as § 4 says.

## Support log and refunds

The owner adopted this rule from DEBT-414 on 2026-12-23.

- **Support log and refunds (F04, F14, F16).**
  - Keep a private log of each cancellation, privacy or refund request: when it arrived, the account match, the action, its basis and cutoff, and the confirmation.
  - Where the person has lost access to the account's email, accept proportionate alternative proof. Account recovery must not become an obstacle to cancelling.
  - On discontinuing the service, or terminating a subscriber without cause, refund the unused paid period from the actual end time. Apply any more favorable mandatory remedy, such as Delaware § 2735(c), and escalate a disputed tax or partial-day calculation.

## Related

- [DEBT-414 F04](https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/blob/63a8f220324b1b6b363913a4cf0865663c8dacc1/docs/debt/debt-414-public-legal-pages-privacy-terms.md): completed-cancellation evidence for the Billing portal and this email path.
- [Terms of Service](../legal/terms-of-service.md) § 4.
