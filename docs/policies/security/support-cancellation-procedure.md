# Support Cancellation Procedure

**Status:** Adopted 2026-09-28 (DEBT-414 F04); § 5 added 2026-11-21 at the owner's delegation (DEBT-414); § 1 steps 3 and 4 aligned with § 3 on 2026-11-22 (#1722 review)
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

When the request comes from an address other than the account's, verify before acting. Never disclose account details while doing so.

1. Ask for **both** of the following, and check each against the Stripe customer. Facts about the account alone (its email address, when it started) do not prove control of it and are not accepted (#1179 review).
   - the card brand and last four digits of the payment method;
   - the date and amount of the most recent charge.
2. If both match, cancel as in § 1 (steps 3–4), and send the confirmation to **both** the requesting address and the account's address. The account's owner therefore learns of it even if the request was not theirs, and can undo it from the Billing page.
3. If they do not match, do not cancel. Explain which facts are needed, and keep the request open.
4. A trial with no payment method needs no cancellation, because it ends without a charge. Tell the learner so, and send the same note to the account's address.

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

## Support log and refunds

The owner adopted this rule from DEBT-414 on 2026-12-23.

- **Support log and refunds (F04, F14, F16).**
  - Keep a private log of each cancellation, privacy or refund request: when it arrived, the account match, the action, its basis and cutoff, and the confirmation.
  - Where the person has lost access to the account's email, accept proportionate alternative proof. Account recovery must not become an obstacle to cancelling.
  - On discontinuing the service, or terminating a subscriber without cause, refund the unused paid period from the actual end time. Apply any more favorable mandatory remedy, such as Delaware § 2735(c), and escalate a disputed tax or partial-day calculation.

## Related

- [DEBT-414 F04](https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/blob/63a8f220324b1b6b363913a4cf0865663c8dacc1/docs/debt/debt-414-public-legal-pages-privacy-terms.md): completed-cancellation evidence for the Billing portal and this email path.
- [Terms of Service](../legal/terms-of-service.md) § 4.
