# BUG-386: A Declined Cancel Write Leaves Its Consent Record Unpruned

**Status:** Open — fix with the next billing code change
**Priority:** P3
**Date:** 2026-11-29

---

## Summary

The retention cleanup deletes a renewal-consent record only after its subscription is marked terminated. When a canceled subscription's event is processed while the user's stored row names another subscription that is current and entitled, the write is declined and that event marks nothing. That is a canceled duplicate, whoever cancels it, or an earlier subscription whose cancel event is first processed after a later one is stored. Its consent records are then not deleted unless the later path under Impact marks them, where the privacy policy says they become eligible for deletion.

The review of BUG-343's closure found this on 2026-11-29. That record said that the consent record "stays unterminated".

## Evidence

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

Each option is a change to build. None exists today.

1. **The webhook marks termination for a canceled subscription even when the write guard declines the write,** as its missing-user path already does. One condition changes. It covers a cancel from any source, once the webhook processes its event: the reconcile, the owner in the Dashboard, and Stripe at a trial's end.
2. **The reconcile marks each duplicate it cancels.** This covers only the reconcile's own cancels. A failed mark is not retried, since the next run no longer lists a canceled subscription as a duplicate.
3. **Both.**
4. **The reconcile marks every canceled subscription in its listing.** Today it requests every status and then keeps only the blocking ones, so a canceled subscription other than the stored row's is dropped before anything marks it. With this change it retries on each run, covers a cancel by anyone, and repairs the unmarked records it reaches. It reaches only customers with a stored row, on a run that gets to that row and does not fail on it, and their 100 newest subscriptions.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-11-29. It is an engineering choice, not an owner decision. ADR-027 already has the webhook start the termination clock (decision 5), and it reserves the owner's instruction for a change to consent text or its version (decision 4), which this is not. Option 1 is the smallest change that covers a cancel the reconcile did not make.

One detail is not to be copied without a decision: the webhook's two existing marks stamp the event's creation time (`event.occurredAt`), which is earlier than the cancellation when an older event is processed after it. The builder picks the new mark's time source, and changes the existing two with it or records why not.

Option 1 does not repair a record already left unmarked. The production count below, taken after the release, says whether any exists. If one does, building option 4 as well repairs the records it reaches. A one-time update, with the owner's approval, repairs the rest, such as a record whose user was deleted or one for a subscription outside the customer's 100 newest.

It is not built with this record. This session treats a change to the webhook's handling of a subscription event as changing the billing flows, so its promotion needs the gated run (`docs/guides/qa/method.md`, "When procedures run", item 2). That is not worth spending on this alone, so the fix rides with the next change to billing code.

## Verification

- [ ] A controller test, red first: a canceled subscription's event that the write guard declines still marks its consent records terminated.
- [ ] The mark's time source is settled as the Resolution asks, with a test for an older event processed after the cancellation.
- [ ] R30's proof list names those tests.
- [ ] Released with the gated run its promotion needs (`docs/guides/qa/billing-and-entitlement.md`).
- [ ] After that release, a read-only production count of consent records with no `subscription_terminated_at` whose subscription Stripe shows as canceled. Records with no user count too. A hit the user's stored row still names may only be waiting for the next reconcile run, so read it again after one before counting it. Each hit is repaired as the Resolution says, and this box is ticked when the count reads zero.

## Related

- BUG-343: its residual makes the duplicate subscription, and its closure review found this.
- ADR-027, decision 5: how long consent evidence is kept, and what starts the termination clock.
