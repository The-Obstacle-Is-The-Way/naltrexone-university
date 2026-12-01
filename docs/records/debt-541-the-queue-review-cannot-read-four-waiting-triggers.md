# DEBT-541: The Weekly Queue Review Cannot Read Four Waiting Triggers

**Status:** Open — close it: the four questions are answered and the owner chose option 3 on 2026-12-01; due 2026-12-06
**Priority:** P4
**Date:** 2026-11-29

---

## Summary

The weekly queue review reads every Waiting trigger against its named evidence. Four limbs name evidence the review cannot read: the owner's own plans, the support mailbox and Neon's console. The index turns a trigger that cannot be checked into a Blocked record with a dated follow-up, and this is that record for all four.

The 2026-11-15 and 2026-11-22 reviews left DEBT-521's limb unread, on the ground that a support report reaches the owner directly (#1722). The 2026-11-29 review asked the owner, and had no answer when it was written. Its questions were answered on 2026-12-01, and the owner chose option 3.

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

**Option 3, chosen by the owner on 2026-12-01.** The four limbs are owner-initiated: the owner tells a session when one happens, and the weekly review reads only what the repository, Sentry and Vercel show. A price-ID change and a hand-made subscription are the owner's own acts, and support mail lands in the owner's own inbox. The 2026-11-15 and 2026-11-22 reviews already treated DEBT-521's limb this way.

The owner was told what option 3 weakens before choosing it: the outside-Checkout row has no limb the review reads, and Neon's storage page goes unread until DEBT-534 sets its spend alert.

So that the four are not forgotten, the pull request that closes this record names them in the index's Now, under the owner's actions, where every session starts, and its change to the weekly-review rule has each review name them there.

## Verification

The answers for the 2026-11-29 review, each recorded here:

- [x] Is a change of either price ID planned, in any environment? *2026-12-01, the owner: no. The owner has thought about a later price change while there are no users, and has decided nothing.*
- [x] Has support had a request that means creating a subscription outside the app's Checkout, or does the owner plan to create one? *2026-12-01, the owner: support has had no request of any kind. The owner named no plan to create one.*
- [x] Since 2026-11-15, has support had a report of a sign-in problem? DEBT-521's row was set that day, and no review since has read this limb. *2026-12-01, the owner: no; none has ever been reported.*
- [x] What storage does Neon's page show for `naltrexone-db`, and does it show any storage, backup or latency warning? *2026-12-01, about 15:20Z, read by a session in the owner's browser at the owner's request: the console's usage since 2026-11-30 reads 45.4 MB of storage, 0.09 CU-hours of compute, 154.31 kB of history and 145.52 kB of network transfer, on the Free plan. Its Overview and Monitoring pages show no storage, backup or latency warning.*
- [x] The owner picks an option, and the four rows and the weekly-review rule say what the review reads. Then this record closes. *2026-12-01: option 3. The pull request that closes this record marks the four triggers owner-initiated, and its rule says what the review reads for them.*

## Related

- DEBT-501, DEBT-521 and DEBT-538: the Waiting rows.
- DEBT-534: Vercel's storage API does not report usage, and its spend alert is not yet set.

Corrected 2026-12-01: the answers and the owner's choice are recorded. A session read Neon's console in the owner's browser at the owner's request, opened from Vercel's Storage page, so the Summary no longer says only the owner can read it; the weekly review still has no login of its own.
