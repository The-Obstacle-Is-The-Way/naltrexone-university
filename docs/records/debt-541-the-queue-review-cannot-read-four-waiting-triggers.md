# DEBT-541: The Weekly Queue Review Cannot Read Four Waiting Triggers

**Status:** Blocked — the owner answers four review questions and picks how later reviews read them; due 2026-12-06
**Priority:** P4
**Date:** 2026-11-29

---

## Summary

The weekly queue review reads every Waiting trigger against its named evidence. Four limbs name evidence only the owner can read: the owner's own plans, the support mailbox and Neon's console. The index turns a trigger that cannot be checked into a Blocked record with a dated follow-up. So each week either the owner answers four questions, or the review leaves the limbs unread. The 2026-11-22 review left such limbs unread. The 2026-11-29 review asked, and had no answer when it was written.

## Evidence

- **The rule.** `docs/records/README.md`, "Weekly human review": "A trigger needing external data that cannot be checked becomes a Blocked record with a dated follow-up."
- **The four limbs,** in the index's Waiting table:
  - DEBT-501, price IDs: "ask the owner" whether a price change is planned. The review can read pull requests, the history of `lib/pricing-data.ts` and when Vercel's price-ID variables last changed. It cannot read a plan.
  - DEBT-501, a subscription made outside the app's Checkout: "check the support mailbox for such a request and ask the owner".
  - DEBT-521: a sign-in regression that reaches the owner as a support report. The review reads the row's Sentry limb.
  - DEBT-538: Neon's storage page and spend alert. Vercel's storage API gives the review the plan and `usageQuotaExceeded` only (DEBT-534).
- **The mailbox.** Support mail goes to `support@addictionboards.com` (`lib/support.ts`), which the owner covers alone (`docs/policies/security/support-cancellation-procedure.md`, § 5).
- **What the 2026-11-29 review could read** is in #1763's description. No pull request or record proposes a price change, and the price-ID variables were last updated on 2026-02-06. Sentry's web project holds no Clerk issue. The 2026-11-24 census measured `clerk_events` at 32 KiB, and Vercel reports `usageQuotaExceeded: false`.

## Impact

- **Users:** none. A support request and a support report arrive in the owner's mailbox, and a price change or a hand-made subscription is the owner's own act. The review reads Neon's quota flag through Vercel.
- **The review:** a weekly round of questions that stalls while the owner is away.

## Options

1. **The owner answers each week.** No change. It stalls whenever the owner is away, as on 2026-11-29.
2. **Give the review its own read:** a read-only view of the support mailbox, and a Neon API key. That adds two credentials to guard, for four limbs that have never fired.
3. **Make the four limbs owner-initiated.** Each row says the owner tells a session when the event happens, and the review reads only what the repository, Sentry and Vercel show. This ends the weekly questions. It relies on the owner recalling the row when the event happens.

## Resolution (decided)

Not decided; it is the owner's. Option 3 is recommended: each event is the owner's own act or lands in the owner's own inbox, and each row's other limbs stay as the review reads them now. It changes how triggers the owner set are checked. The owner moved DEBT-501's price-ID row to Waiting on 2026-11-15.

## Verification

- [ ] The owner's four answers for 2026-11-29 are recorded here:
  - Is a price change planned?
  - Has support had a request that means creating a subscription outside the app's Checkout?
  - Has support had a report of a sign-in problem?
  - Does Neon's storage page show any impact from the `clerk_events` table?
- [ ] The owner picks an option, and the four rows and the weekly-review rule say what the review reads. Then this record closes.

## Related

- DEBT-501, DEBT-521 and DEBT-538: the Waiting rows.
- DEBT-534: Vercel's storage API does not report usage.
