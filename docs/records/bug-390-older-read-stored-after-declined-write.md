# BUG-390: An Older Stripe Read Can Be Stored After a Declined Newer One

**Status:** Verifying — closes as Resolved: released on 2026-12-14 after the gated billing run passed; due 2026-12-17
**Priority:** P3
**Date:** 2026-12-10

---

## Summary

Every writer that refreshes a subscription from Stripe reads the stored row's version, then reads Stripe, and writes only if the version has not moved (BUG-287's fence). Only an accepted write moves the version. A write the guard declines leaves it where it was. So a writer whose Stripe read is older can still store it after a newer read of the same subscription was declined. That breaks R12: a billing event never moves a subscription back to an older state.

The gap opens when an older read of a subscription is entitled and ranks above the stored row, and a newer read of that subscription was declined because the stored row names another subscription that is current and entitled. This is the case with a trigger that can be described. A user's stored row names a current subscription. A second subscription of theirs is created, and it is canceled before any of its events is stored. Its cancel event is declined. An older read of the second subscription then writes it as active.

- If the older read is the Checkout completion's, it also stores the consent record after the cancel event's termination mark has run, so the record is unmarked.
- If it is the reconcile's, the reconcile then cancels the first subscription as the duplicate, and the user holds none.

CodeRabbit's fifth review of #1835 found the consent case on 2026-12-10, against BUG-386's record. The gap was there before that pull request. The runbook for `stripe_duplicate_subscription` already says what to do with a row left this way (`docs/architecture/observability.md`); no record named the gap.

## Evidence

The code as it stood at `8114286e3`.

- **The fence.** `persistSubscriptionObservation` reads the version, then reads Stripe, then writes with that version as `expectedVersion`. On a conflict it repeats all three, for three attempts in all (`src/application/shared/persist-subscription-observation.ts`).
- **Only an accepted write moves the version.** `upsert` returns `write_guard_rejected` before the statement that stores `version: nextVersion` (`src/adapters/repositories/drizzle-subscription-repository.ts`). `FakeSubscriptionRepository` does the same.
- **That behavior is pinned.** The shared scenario `keeps the version unchanged when the write guard rejects` runs against the fake and Postgres (`tests/shared/subscription-observation-version-contract.ts`). It came with BUG-287's fix (#635), whose record gives no reason for it.
- **The guard accepts a subscription that ranks above the stored one.** `shouldPersistSubscriptionWrite` refuses a non-entitled subscription while the stored one is current and entitled, and accepts an entitled one with a later period end (`src/domain/services/subscription-write-guard.ts`, `compareCanonicalSubscriptionCandidates`).
- **The consent record follows the write.** After a persisted completion write, the webhook stores the consent record in the same transaction. A cancel event's mark, `markCanceledSubscriptionTerminated`, updates the records that exist when it runs (`src/adapters/controllers/stripe-webhook-controller.ts`).
- **Reproduced twice on 2026-12-10,** by the filing session and by the agent that challenged this record, each with its own temporary test over `processStripeWebhook`, the webhook test harness and the maintained fakes. Neither test is in the tree. The stored row named `sub_current`, active. A completion for `sub_new` (active, a later period end, with its consent) had its fenced Stripe read answered. A `customer.subscription.deleted` event for `sub_new` was then processed to its end: declined, with the version unchanged. Then the completion's write ran. The stored row read `sub_new`, active, and its one consent record had no `subscriptionTerminatedAt`. With the two events in the other order, the row read canceled and the record was marked.
- **Two more cases, run by the challenging agent.** With `unpaid` in place of canceled, the older read was stored as active too, with its consent record. With the reconcile as the older writer, it stored `sub_new` as active and then canceled `sub_current` as the duplicate, so both were canceled in Stripe. The reconcile cancels from what it read, after its write (`src/adapters/jobs/reconcile-stripe-subscriptions.ts`).

What happens afterwards. The challenging agent ran each of these, except where it says read.

- **While the row reads the second subscription as active,** every event of the first one is declined, and each raises `stripe_duplicate_subscription` ("Kept the stored subscription over an entitled competing one"). That alert is the only signal. The reconcile writes the first subscription while it is blocking; the guard declines that write too, and a declined write marks nothing.
- **A later event of the second subscription** stores its canceled state and marks the consent record: a write for the subscription the row names is always accepted. It takes an event not yet processed, such as a failed delivery sent again or one of that subscription's invoice events. An event already recorded as processed writes nothing when it is sent again.
- **The success page** for the second subscription's Session stores its canceled state and marks nothing (`app/(marketing)/checkout/success/checkout-success-sync.tsx`).
- **Once the canceled state is stored while the first subscription is active,** the user reads as not entitled until the reconcile's next run on the row, or the first subscription's next event, names the first one again. The two events in their plain order, with no race, end the same way.
- **The reconcile, once the customer has no blocking subscription,** writes the row's own subscription as Stripe has it, canceled, and marks its consent records. It runs daily at 08:00 UTC (`vercel.json`).
- **The first subscription's renewal.** Once its period end moves past the stored one, or the stored period end passes, its write is accepted and the row names it again. From then on the reconcile passes over the canceled subscription, and only a later event of that subscription would mark its consent record: the state BUG-386 describes. For two subscriptions on the same plan this is the usual end, within one billing period.

## Impact

- **Entitlement.** While the row reads the second subscription as active, the user is entitled, as they are through the first. If the first then ends as canceled, access lasts until the next reconcile run that reaches the row, about a day. If it becomes unpaid or paused instead, which is blocking but not entitled, the reconcile's write is declined on every run, and access lasts until the stored period end: up to a year on an annual plan. If the canceled state is stored while the first is active, the user reads as not entitled for up to about a day, as above.
- **The reconcile as the older writer.** The user's remaining subscription is canceled.
- **What the app reads.** The row's subscription, plan, start, billing anchor and period end are the canceled one's. Read, not run: renewal notices are scheduled from the stored row (`src/adapters/jobs/send-due-renewal-notices.ts`), so they follow the canceled subscription and the first one gets none; and a trial card-setup completion for the first subscription would end as `billing_ownership_mismatch`.
- **Retention.** The consent record is unmarked, as in BUG-386, and in the usual end above it stays so. BUG-386's production count is taken once, after its release, and counts one that exists then.
- **Likelihood: very low.** All of these must hold:
  1. A user whose stored subscription is current and entitled gets a second one, which is BUG-343's residual. On the same plan the second always ranks above the first, since its period ends later.
  2. The second is canceled, or otherwise stops being entitled, before any of its events is stored, so within seconds of its creation. The app's only cancel call is the reconcile's cancel of a duplicate, and by its own read it cancels the lower-ranked one. The runbook tells the owner to cancel that one too. So this takes a cancel of the higher-ranked one from outside the app, in the Dashboard or through the API, in those seconds.
  3. An older read of it is in flight: one of its events, or a reconcile run on the user's row, reads Stripe before the cancellation and writes after the cancel event is processed to its end. That writer must stall between its Stripe read and its write for longer than Stripe takes to deliver the cancel event and the webhook takes to process it.

## Options

1. **Every completed write attempt moves the version, a declined one too.** The repository bumps the row's version, in the transaction that already holds the row's lock, when the guard declines a write. The older read then gets a version conflict, reads Stripe again, and sees the newer state. One change covers all four writers (the webhook, the success page, Checkout's sync of a subscription Stripe already holds, and the reconcile) and every effect above. The challenging agent ran this on a model of the change, a subclass of the fake: the held completion read Stripe a third time, was declined, and stored no consent record, as a completion whose write is declined does today; the row kept naming the first subscription.
   - It reverses the pinned scenario above, and the comment above the version bump in the Drizzle repository.
   - The cost, on the same model: with four, five and six simultaneous declined events for one user, one, two and three of them ran out of attempts, where none does today. A burst of accepted events of that size does the same today. A writer that runs out fails in its own way: the webhook answers 500 and Stripe sends the event again, the success page falls back to the stored row, Checkout's sync raises `checkout_stripe_holds_unrecorded`, and the reconcile counts a failed row.
   - It does not cover a cancel from outside the app that lands between the reconcile's write and its cancel of the duplicate. No version can: that step acts on Stripe, not on the row.
2. **Only a declined canceled write moves the version.** Fewer repeated reads. It leaves the gap for a declined write that is not canceled, such as the unpaid case above.
3. **The reconcile marks every canceled subscription in its listing** (BUG-386's option 4). This marks the consent record on a later run, for a customer with a stored row. It does not stop the older read from being stored.
4. **Leave it,** and rely on the runbook and BUG-386's production count.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-10. It is an engineering choice: it changes no price, text or policy. It closes the gap where it is, in the fence, for every writer. A second agent challenged this record the same day, confirmed on the model that option 1 closes the race, and found no better option. It goes in its own pull request, not #1835: it changes the write path all four writers share and reverses a pinned scenario, so it needs its own review and the gated billing run.

Built 2026-12-13. When the guard declines a write, `DrizzleSubscriptionRepository.upsert` sets the row's version to the next one, in the transaction that already holds the user's advisory lock and the row's lock, and changes nothing else on the row; `FakeSubscriptionRepository` does the same. A writer that read the version before the declined write then gets a version conflict and reads Stripe again, as it does after an accepted write. `persistSubscriptionObservation` is unchanged.

## Verification

- [x] A controller test, red first: a completion whose Stripe read came before a declined cancel of the same subscription stores neither that subscription as active nor an unmarked consent record. `stores neither an older read nor its consent after a declined cancel of the same subscription` (`stripe-webhook-controller-version-fence.test.ts`) read `sub_new` as the stored subscription before the fix.
- [x] A reconcile test, red first: a reconcile whose read came before a declined cancel of the higher-ranked subscription cancels nothing. `cancels nothing when a declined cancel of the higher-ranked subscription lands after its read` (`reconcile-stripe-subscriptions-version-fence.test.ts`) canceled the stored subscription as the duplicate before the fix.
- [x] The pinned scenario is reversed for the fake and Postgres: a declined write moves the version (`docs/guides/testing/fake-contracts.md` updated with it). `moves only the version when the write guard rejects`, and a new scenario, `refuses a write whose version predates a declined write`, each failed on both before the fix.
- [x] R12's proof list names the new tests.
- [x] The retry cost is measured on the built change: how many of a burst of declined events for one user run out of attempts. On local Postgres, with a temporary integration harness that was not kept (each writer on its own connection running `persistSubscriptionObservation` over `DrizzleSubscriptionRepository`) and a fixed 200 ms Stripe read, none of two or three simultaneous declined writes ran out, and one, two and three of four, five and six did. With reads of 100 to 400 ms, five runs each: four lost 0 or 1, five 1 or 2, six 2 or 3. A burst of accepted writes of each size, measured the same way, lost the same numbers. So a declined burst now costs what an accepted one already did.
- [x] Released with the gated run its promotion needs (`docs/guides/qa/billing-and-entitlement.md`). The run passed on the dev preview built from `f365c0d4d`, on 2026-12-14 from 01:50 to 03:36 UTC. After each billing event, from the trial through the reactivation, the stored subscription matched Stripe, and every webhook event processed without error. Promotion #1846 merged at 03:58 UTC, and production served it from 04:15 UTC.

## Related

- BUG-287: the version fence this gap is in.
- BUG-386: the termination mark, which covers the consent records that exist when it runs.
- BUG-343: its residual makes the second subscription, and its runbook covers a row left this way.
