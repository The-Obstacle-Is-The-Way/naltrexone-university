# BUG-386: A Declined Cancel Write Leaves Its Consent Record Unpruned

**Status:** Verifying — closes as Resolved: production held no unmarked consent record of a canceled subscription on 2026-12-13; due 2026-12-17
**Priority:** P3
**Date:** 2026-11-29

---

## Summary

The retention cleanup deletes a renewal-consent record only after its subscription is marked terminated. When a canceled subscription's event is processed while the user's stored row names another subscription that is current and entitled, the write is declined and that event marks nothing. That is a canceled duplicate, whoever cancels it, or an earlier subscription whose cancel event is first processed after a later one is stored. Its consent records are then not deleted unless the later path under Impact marks them, where the privacy policy says they become eligible for deletion.

The review of BUG-343's closure found this on 2026-11-29. That record said that the consent record "stays unterminated".

## Evidence

The code as it stood at `d00a3e4a4`, before the fix.

- **The cleanup needs the mark.** `pruneExpired` deletes only records whose `subscription_terminated_at` is set and whose `retain_until` has passed (`src/adapters/repositories/drizzle-renewal-consent-record-repository.ts`).
- **The webhook marks on two paths** (`src/adapters/controllers/stripe-webhook-controller.ts`). It marks a canceled subscription terminated when its write was persisted (`write.persisted && nextSubscriptionUpdate.status === 'canceled'`). It also marks one whose user is missing (`persistAcknowledgedOutcome`), where no write is made.
- **The write guard declines the third case.** While the stored subscription is current and entitled, a canceled subscription under another ID is refused (`shouldPersistSubscriptionWrite`, `src/domain/services/subscription-write-guard.ts`). The write is not persisted, so the webhook marks nothing. It still records the event as processed, so a redelivery stops before the write.
- **The reconcile marks only the subscription it keeps** (`markSubscriptionTerminated` for `canonical`, `src/adapters/jobs/reconcile-stripe-subscriptions.ts`). The duplicate cancels that follow mark nothing. A later run acts only on the stored row's own subscription and the customer's blocking ones, so it passes over a canceled duplicate.
- **Both subscriptions can hold a consent record.** In BUG-343's TEST-mode re-run (2026-11-29, #1768), two pages were completed in turn, each completion was stored, and each left a consent record. The run shows no more than that. It never delivered a duplicate's cancel event to the app, and its leftover consent records were removed by hand without a read of `subscription_terminated_at`. The rest of this record rests on the code above.
- **The rule and the policy.** R30: "The first observed subscription termination starts the retention clock". The privacy policy's retention table: "Eligible for deletion after the later of three years after consent or one year after subscription termination."

## Impact

- **Users:** nothing visible. Nothing is deleted early or exposed, and nothing else reads the column.
- **Retention:** a consent record of such a subscription is not deleted, where the policy says it becomes eligible for deletion and may remain longer. Its acknowledgment delivery rows, which hold the recipient address and the message, are deleted only with it. A record's floor is three years after its consent, so that is the earliest this can matter.
- **Likelihood:** low. The first case takes a second subscription for one user, which is BUG-343's residual. The second takes a cancel event that is first processed after a later subscription is stored. Stripe sends the cancel event at cancellation, so the second case takes a delivery that fails or lags. While the stored row still names a canceled subscription and the customer holds no blocking one, a reconcile run that reaches that row and does not fail on it marks it.

One later path can still mark such a record: a later event for that subscription, processed after the stored one stops being current and entitled, is persisted and marks it.

## Options

Each option was a change to build when this was filed. Option 1 is now built.

1. **The webhook marks termination for a canceled subscription even when the write guard declines the write,** as its missing-user path already does. One condition changes. It covers a cancel from any source, once the webhook processes its event: the reconcile, the owner in the Dashboard, and Stripe at a trial's end. It marks the consent records that exist when it runs.
2. **The reconcile marks each duplicate it cancels.** This covers only the reconcile's own cancels. A failed mark is not retried, since the next run no longer lists a canceled subscription as a duplicate.
3. **Both.**
4. **The reconcile marks every canceled subscription in its listing.** Today it requests every status and then keeps only the blocking ones, so a canceled subscription other than the stored row's is dropped before anything marks it. With this change it retries on each run, covers a cancel by anyone, and repairs the unmarked records it reaches. It reaches only customers with a stored row, on a run that gets to that row and does not fail on it, and their 100 newest subscriptions.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-11-29. It is an engineering choice, not an owner decision. ADR-027 already has the webhook start the termination clock (decision 5), and it reserves the owner's instruction for a change to consent text or its version (decision 4), which this is not. Option 1 is the smallest change that covers a cancel the reconcile did not make.

**The mark's time, decided 2026-12-10 by the building session.** All three webhook marks stamp the time the webhook processes the event (`deps.now()`), as the reconcile's mark does. The two existing marks stamped the event's creation time (`event.occurredAt`). The webhook reads a subscription's current state from Stripe for every event (`retrieveAndNormalizeStripeSubscription`, `src/adapters/gateways/stripe/stripe-webhook-processor.ts`), so an older event first processed after the cancellation reports `canceled` with a creation time before it. That started the one-year clock early, by the gap between that event and the cancellation, and such a record could be deleted that much before the policy's floor. The processing time is not earlier than the termination, apart from seconds of clock difference between the app and Stripe, so the floor is not short; a late delivery only keeps a record longer, which the policy allows. It is also what R30 says: the first observed termination starts the clock. Not chosen: Stripe's `ended_at`, the exact time. It would add a field to the webhook schema, the normalizer, the port and the fakes, to move a floor counted in years by a delivery's lag.

Option 1 does not repair a record already left unmarked. The production count below, taken after the release, says whether any exists. If one does, building option 4 as well repairs the records it reaches. A one-time update, with the owner's approval, repairs the rest, such as a record whose user was deleted or one for a subscription outside the customer's 100 newest.

Built on 2026-12-10, in the pull request that builds DEBT-528's steps, which change billing code too. A change to the webhook's handling of a subscription event changes the billing flows, so the promotion that carries it needs the gated run (`docs/guides/qa/method.md`, "When procedures run", item 2). One run covers both. The webhook now marks a canceled subscription's consent records even when its write is declined (`markCanceledSubscriptionTerminated`, `src/adapters/controllers/stripe-webhook-controller.ts`), and each of its marks stamps the processing time.

**What the mark does not cover.** A mark updates the consent records that exist when it runs. A completion that read Stripe before the cancellation can store its consent record after a declined cancel event's mark. That record is unmarked until a later event of its subscription or a reconcile run marks it, and BUG-390 shows that usually neither does. That is a gap in the write fence, there before this fix, and BUG-390 holds it. The production count below is taken once, and counts such a record if it exists then.

## Verification

- [x] A controller test, red first: a canceled subscription's event that the write guard declines still marks its consent records terminated. `starts legal retention when the write guard declines a canceled subscription` (`stripe-webhook-controller-subscription-writes.test.ts`) read `subscriptionTerminatedAt: null` before the fix. It also holds that the kept subscription's record stays unmarked, and a second test that a declined subscription that is not canceled marks nothing.
- [x] The mark's time source is settled as the Resolution asks, with a test for an older event processed after the cancellation: `starts legal retention at the processing time when an older event is first processed after the cancellation`, red before the fix on the event's creation time. The persisted-write and missing-user tests now pin the processing time too.
- [x] R30's proof list names those tests.
- [x] Released with the gated run its promotion needs (`docs/guides/qa/billing-and-entitlement.md`). The run passed on the dev preview on 2026-12-12, and its trial cancellation marked that trial's consent records terminated. Promotion #1840 merged that day, and production served it from 20:46 UTC.
- [x] After that release, the session that promotes the fix takes a read-only production count of consent records with no `subscription_terminated_at` whose subscription Stripe shows as canceled. Records with no user count too. A hit the user's stored row still names may only be waiting for the next reconcile run, so read it again after one before counting it. Each hit is repaired as the Resolution says, and this box is ticked when the count reads zero. Counted on 2026-12-13 at 16:00 UTC, with the owner's yes, in one read-only transaction and one Stripe read. The count is zero:
  - 10 consent records, 9 of them marked;
  - the one unmarked record has a user, and its subscription is the owner's live purchase of 2026-11-24 (DEBT-501 item 7);
  - Stripe shows that subscription active, set to end on 2026-12-24, and the user's stored row names it.

## Related

- BUG-343: its residual makes the duplicate subscription, and its closure review found this.
- BUG-390: a consent record stored after the mark, by a completion that read Stripe before the cancellation.
- ADR-027, decision 5: how long consent evidence is kept, and what starts the termination clock.

Corrected 2026-12-10: audited against the code at `d00a3e4a4` before the build; the evidence stands. The mark's time source is decided: the webhook's processing time, for all three webhook marks. Built the same day with DEBT-528's steps; the status is Verifying on merge. The review of that build found that a mark covers only the records that exist when it runs; the Resolution now says so, and the rest is BUG-390.
