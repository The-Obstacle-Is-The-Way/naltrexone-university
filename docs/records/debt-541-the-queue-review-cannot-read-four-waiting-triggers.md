# DEBT-541: The Weekly Queue Review Cannot Read Four Waiting Triggers

**Status:** Blocked — the owner answers four review questions and picks how later reviews read them; due 2026-12-06
**Priority:** P4
**Date:** 2026-11-29

---

## Summary

The weekly queue review reads every Waiting trigger against its named evidence. Four limbs name evidence only the owner can read: the owner's own plans, the support mailbox and Neon's console. The index turns a trigger that cannot be checked into a Blocked record with a dated follow-up, and this is that record for all four.

The 2026-11-15 and 2026-11-22 reviews left DEBT-521's limb unread, on the ground that a support report reaches the owner directly (#1722). The 2026-11-29 review asked the owner, and had no answer when it was written.

The four rows keep their own priorities. This record is only the gap in reading them.

## Evidence

- **The rule.** `docs/records/README.md`, "Weekly human review": "A trigger needing external data that cannot be checked becomes a Blocked record with a dated follow-up."
- **The four limbs,** in the index's Waiting table:
  - DEBT-501, price IDs: "ask the owner" whether a price-ID change is planned. The review can read pull requests, the history of `lib/pricing-data.ts` and when Vercel's price-ID variables last changed. It cannot read a plan.
  - DEBT-501, a subscription made outside the app's Checkout: "check the support mailbox for such a request and ask the owner". It is that row's only limb, since the row calls the webhook's `metadata_missing` log an unreliable signal.
  - DEBT-521: a sign-in regression that reaches the owner as a support report. The review reads the row's Sentry limb.
  - DEBT-538: Neon's storage page and spend alert. Vercel's storage API gives the review the plan, availability and `usageQuotaExceeded`, and no usage figure (DEBT-534). DEBT-534 has not yet set the spend alert.
- **The mailbox.** Support mail goes to `support@addictionboards.com` (`lib/support.ts`). The support coordinator covers it (`docs/policies/security/support-cancellation-procedure.md`, § 5), and the coordinator is the owner (`docs/policies/security/information-security-program.md`, § 4).
- **Two rules already stand where the owner would act:** "Stripe price ID rule" in `docs/architecture/environments.md`, and "No out-of-band subscription Checkout Sessions" in `docs/architecture/integrations/stripe.md`, which covers a Session, not a subscription made in the Dashboard.
- **What the 2026-11-29 review could read** is in #1763's description. No pull request or record proposes a price change, and the price-ID variables were last updated on 2026-02-06. Sentry's web project holds no Clerk issue in 30 days. The 2026-11-24 census measured `clerk_events` at 32 KiB, and Vercel reports `usageQuotaExceeded: false`.

## Impact

- **Users:** none while the owner recalls the rows. The price-ID and outside-Checkout rows say what a missed one costs: a changed price ID makes webhooks answer 500, and a subscription made outside Checkout gives its payer no access.
- **The review:** a weekly round of questions that stalls while the owner is away.

## Options

1. **The owner answers each week.** No change. Each week the owner is away, the rule files a record like this one.
2. **Give the review its own read:** a read-only view of the support mailbox, and a Neon API key. That covers three limbs at most, since no credential reads a plan. The mailbox holds customers' mail, and both credentials need guarding.
3. **Make the four limbs owner-initiated.** Each row says the owner tells a session when the event happens, and the review reads only what the repository, Sentry and Vercel show. This ends the weekly questions. It relies on the owner recalling the row at the moment of acting, where the two rules above already stand. Two limbs get weaker: the outside-Checkout row would have no limb the review reads, and Neon's storage page would go unread until DEBT-534 sets its spend alert.

## Resolution (decided)

Not decided; it is the owner's. Option 3 is recommended. A price-ID change and a hand-made subscription are the owner's own acts, and support mail lands in the owner's own inbox. The 2026-11-15 and 2026-11-22 reviews already treated DEBT-521's limb this way. Option 3 changes how triggers the owner set are checked: the owner moved DEBT-501's price-ID item to Waiting on 2026-11-15.

## Verification

The owner's answers for the 2026-11-29 review, each recorded here:

- [ ] Is a change of either price ID planned, in any environment?
- [ ] Has support had a request that means creating a subscription outside the app's Checkout, or does the owner plan to create one?
- [ ] Since 2026-11-15, has support had a report of a sign-in problem? DEBT-521's row was set that day, and no review since has read this limb.
- [ ] What storage does Neon's page show for `naltrexone-db`, and does it show any storage, backup or latency warning?
- [ ] The owner picks an option, and the four rows and the weekly-review rule say what the review reads. Then this record closes.

## Related

- DEBT-501, DEBT-521 and DEBT-538: the Waiting rows.
- DEBT-534: Vercel's storage API does not report usage, and its spend alert is not yet set.
