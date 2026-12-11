# BUG-391: A New User's First Requests Still Deadlock, and the Retry Can Run Out

**Status:** Open — build option 3 in its own pull request; due 2026-12-18
**Priority:** P3
**Date:** 2026-12-11

---

## Summary

A new user's first page can arrive as several requests at once. Each finds no `users` row and provisions one through the same upsert. When three or more run together, Postgres can find a deadlock among them. It aborts one, after that one has waited out `deadlock_timeout`, which is one second. BUG-332, closed on 2026-10-23, made the session gateway retry the aborted request, for three attempts in all. The retry hides most failures. It does not remove the deadlock:

- **A request that loses can lose again.** After three losses it fails with "Failed to ensure user row", which is BUG-332's failure. On 2026-12-11 the six-request contract test failed with that message in CI, for two of its six requests in one round. The cause is inferred, as Evidence explains.
- **Each lost attempt waits at least a second.** A first visit that succeeds can still stall for one to several seconds.
- **The test for this depends on timing.** It runs 100 rounds under the 10-second test limit, so it also fails when one run's stalls add up to ten seconds. A local run failed that way on 2026-10-15.

This is BUG-332 again. That record said to reopen it if the error recurred. A closed ID is not reused, so this record continues it.

## Evidence

**The failure.** The first CI run for #1835's head on 2026-12-11 failed, in its "Integration tests" step, in `tests/integration/session-identity-contract.integration.test.ts`, "provisions one row for six concurrent first requests on separate connections". Two of the six requests were rejected with `ApplicationError: Failed to ensure user row`. The test took 7,394 ms and its file 7,685 ms. The second attempt passed, with the file at 932 ms.

- **The cause is inferred.** The test reports `String(result.reason)`, which drops the error's cause, and CI keeps no Postgres log. `DrizzleUserRepository.mapDbError` gives that message to any database error that is not a unique violation. The time is what points to the retry running out: three lost attempts need at least 3.3 seconds, which is three one-second deadlock waits and the retry's pauses of 100 ms and 200 ms, and the file with all 100 rounds otherwise takes about a second.
- **Not that pull request.** It changes none of the files on this path.
- **Not the `postgres` driver's update** from 3.4.9 to 3.4.10, which reached `dev` the same day. The stalls below go back to November, on 3.4.9.

**The retry.** `ClerkAuthGateway.provisionFromClerk` runs `ensureClerkUser` through the shared `retry` with `DEFAULT_RETRY_OPTIONS` and `isPostgresDeadlock` (`src/adapters/gateways/clerk-auth-gateway.ts`). That is three attempts with pauses of 100 ms and 200 ms and no jitter (`src/adapters/shared/retry-defaults.ts`). The third loss is thrown.

**The statement.** `upsertOnce` runs `INSERT … ON CONFLICT (clerk_user_id) DO UPDATE` (`src/adapters/repositories/drizzle-user-repository.ts`). The table has a second unique index, `users_email_uq`, which the statement does not resolve conflicts on. The Postgres log shows each deadlock as two of these statements: one "waits for ShareLock on speculative token" of the other's transaction, and the other "waits for ShareLock on transaction" of the first.

**CI history.** On 2026-12-11 the filing session read the file's duration from the log of each of the 259 completed CI runs from 2026-11-25 to 2026-12-11. In 247 the file passed and its duration is printed. The other 12 runs failed or were canceled, and their logs do not show the file running.

- 196 of the 247 took under 1.6 seconds, and 7 took 1.6 to 1.9 seconds.
- 44 took 1.9 seconds or more. Of those, 15 took 2.9 seconds or more, 5 took 3.9 seconds or more, and 2 took 4.9 seconds or more; the longest was 5,138 ms.
- The longer durations sit about a second apart, which is the deadlock wait. So the reading is that a run at 1.9 seconds or more held at least one deadlock: about one run in six. This too is inferred from durations.

**An earlier failure.** A local full gate on 2026-10-15 failed on this test with "Test timed out in 10000ms". BUG-332's retry, written on 2026-10-08, was in that tree. BUG-332's record, closed eight days after the failure, does not mention it. The log is the session's own saved gate output, which is not in the repository.

**Local measurements, 2026-12-11.** A temporary test, not in the tree, in the contract test's shape: a number of first requests for one new user, each on its own connection, released together. It ran against this clone's test database, Postgres 16.15 from the image CI uses, with `deadlock_timeout` at its default. Deadlocks are counted from the Postgres log.

|Requests|Rounds|Deadlocks|Rounds over 0.5 s|Longest round|Failed rounds|
|---|---|---|---|---|---|
|2|3,000|0|0|70 ms|0|
|3|3,000|4|4|1,126 ms|0|
|4|3,000|10|9|2,127 ms|0|
|6|3,000|72|53|5,223 ms|0|

- **Six requests, every run that day:** 24,000 rounds, 642 deadlocks, no failed round. In the 9,000 rounds that counted losses for each request, 140 requests lost once, 6 lost twice and none lost three times.
- **Chains.** Within one round the deadlocks come one after another, about a second apart. Up to five were seen in one round, and one request was the victim twice in such a chain.
- **Two requests** produced 1,144 `users_email_uq` errors in their 3,000 rounds, which is BUG-320's race and its retry at work, and no deadlock.
- **The local rate is higher than CI's:** about 2.7 deadlocks in 100 rounds here, against about 0.2 by the durations above. The local figures show the shape, not CI's rate.

**Two candidate fixes, measured the same way,** with six requests and 3,000 rounds each:

- The upsert under the Clerk tombstone advisory lock, in one transaction: no deadlock and no `users_email_uq` error.
- `INSERT … ON CONFLICT DO NOTHING` first, then today's upsert: no deadlock and no `users_email_uq` error.

In that session a round took about 56 ms with the lock and about 28 ms with the insert first, against about 36 ms for today's path when it met no deadlock.

## Impact

- **A new user's first visit.** When three or more first requests run together and deadlock, one of them waits a second or more for each attempt it loses, and the page waits with it. A request that loses three times fails, and the user sees an error. A reload succeeds, because the row exists by then. Nothing is lost or corrupted: an aborted attempt rolls back.
- **How often this happens in production is not known.** Two first requests at once have probably happened there: BUG-320 came from two production errors that such a race best explained. Two alone did not deadlock in 3,000 local rounds. Sentry was not read for this record. BUG-332's last reading, to 2026-10-23, counted no "Failed to ensure user row" event, and traffic is light. A stall that ends in success reports nothing.
- **CI and the local gate.** About one CI run in six carries the stall. One of the 248 CI runs of the test in the history above failed, counting the failed attempt, and one local gate failed in October. Each failure costs a re-run, and the re-run rule asks for the cause on the pull request first.

## Options

1. **A longer or jittered retry.** More attempts, or random pauses, so that retried requests do not come back together. A third loss becomes rarer. The deadlock stays, and so do its one-second waits: with the chain of five seen above, a request could wait five seconds and still succeed.
2. **Provision under the Clerk tombstone advisory lock, in one transaction.** This was BUG-332's option 2, and it is DEBT-502 item 2's shape. First requests for one Clerk user then run one at a time. Measured: no deadlock. It adds a lock to every provisioning and every billing refresh. Its order against the deletion path has to be proven, which is why DEBT-502 item 2 pairs it with the tombstone check and two interleaving proofs, and schedules it after items 3 and 1.
3. **Insert first with `ON CONFLICT DO NOTHING`, then run today's upsert unchanged.** With no conflict target, Postgres handles a conflict on any unique index, `users_email_uq` included. By the filing session's reading of Postgres's notes on speculative insertion, simultaneous first inserts then settle without a cycle: one inserts, and each of the others waits for it and inserts nothing. The upsert that follows finds the committed row and updates it, which inserts nothing. Measured: no deadlock, and no `users_email_uq` error, so BUG-320's race goes too.
   - It adds no lock and changes no error handling. An email that another identity's row holds still fails in the unchanged upsert, as it does today (BUG-284).
   - Cost: one more statement. On a billing refresh the row exists, so that statement inserts nothing; the fix's pull request decides whether to try the update first there.
   - Not covered: a row deleted between the two statements, which sends the upsert back to today's insert. The retries stay for that.
4. **Leave it,** and re-run CI when the test fails. The first-visit stall stays, and so does about one failed CI run in 250.

## Resolution (decided)

Option 3, chosen by the filing session on 2026-12-11. It is an engineering choice: it changes no price, text or policy.

- It removes the cause in the statement, for every caller of `upsertByClerkId`: the session gateway, the billing refresh and the `user.updated` webhook.
- Option 2 stays with DEBT-502 item 2. Its reason there is the race with deletion, not this deadlock, and this record does not move it ahead of items 3 and 1.
- BUG-320's and BUG-332's retries stay as defense, as DEBT-502's note of 2026-10-17 asks.

It is not built. It goes in its own pull request by 2026-12-18, held by the filing session. The pull request that filed this record gives the run and commit IDs behind the evidence.

## Verification

- [ ] An integration test, red first: rounds of six simultaneous first requests in which no attempt meets a deadlock or a `users_email_uq` error, counted at the repository. The fix's pull request states how many of its runs failed before the change.
- [ ] The six-request contract test reports each rejection's SQLSTATE, so a later failure names its cause.
- [ ] The fake and the Postgres repository still agree, and `docs/guides/testing/fake-contracts.md` is updated if the upsert's observable behavior changes.
- [ ] Sentry, read-only: the count of "Failed to ensure user row" events since 2026-10-23 is recorded here.
- [ ] After the fix reaches `dev`, the file's duration in the next 100 CI runs is recorded here, with none at 1.9 seconds or more. Today 44 of 247 are.

## Related

- BUG-332, closed: the deadlock and its retry. This record continues it.
- BUG-320, closed: the two-request race on `users_email_uq`, which option 3 also removes.
- DEBT-502 item 2: provisioning under the tombstone lock, for the race with deletion.
- DEBT-503 item 1: its contract test is the one that shows this.
- BUG-284: the identity rule the unchanged upsert keeps.
