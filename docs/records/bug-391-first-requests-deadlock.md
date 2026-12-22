# BUG-391: A New User's First Requests Still Deadlock, and the Retry Can Run Out

**Status:** Open — 100 CI runs of the six-request test with no aborted transaction; due 2027-01-12
**Priority:** P3
**Date:** 2026-12-11

---

## Summary

A new user's first page can arrive as several requests at once. Each finds no `users` row and provisions one through the same upsert. When three or more run together, Postgres can find a deadlock between two of them. It aborts one, after that one has waited out `deadlock_timeout`, which is one second. BUG-332, closed on 2026-10-23, made the session gateway retry the aborted request, for three attempts in all. The retry hides most failures. It does not remove the deadlock:

- **A request that loses can lose again.** After three losses it fails with "Failed to ensure user row", which is BUG-332's failure. On 2026-12-11 the six-request contract test failed with that message in CI, for two of its six requests in one round. The cause is inferred, as Evidence explains.
- **Each lost attempt waits at least a second.** A first visit that succeeds can still stall for one to several seconds.
- **Two tests depend on that timing.** The six-request contract test runs 100 rounds under the 10-second test limit, so it also fails when one run's stalls add up to ten seconds. A local run failed that way on 2026-10-15. The repository's own concurrent-upsert test has no retry above it.

This is BUG-332 again. That record said to reopen it if the error recurred. A closed ID is not reused, so this record continues it. The fix is in the pull request that filed this record: the upsert now updates an existing row, and otherwise inserts with `ON CONFLICT DO NOTHING` before the old statement runs.

## Evidence

**The failure.** The first CI run for #1835's head on 2026-12-11 failed, in its "Integration tests" step, in `tests/integration/session-identity-contract.integration.test.ts`, "provisions one row for six concurrent first requests on separate connections". Two of the six requests were rejected with `ApplicationError: Failed to ensure user row`. The test took 7,394 ms. The second attempt passed.

- **The cause is inferred.** The test reported `String(result.reason)`, which drops the error's cause, and CI keeps no Postgres log. `DrizzleUserRepository.mapDbError` gives that message to any database error that is not a unique violation. The time is what points to the retry running out. One request that loses three times needs at least 3.3 seconds: three one-second deadlock waits and the retry's pauses of 100 ms and 200 ms. Two rejected requests are six lost attempts, and the deadlocks of one round come about a second apart (649 of the 655 gaps the challenging agent measured were at least a second), so six take a little over six seconds.
- **Not that pull request.** It changes none of the files on this path.
- **The `postgres` driver's update is not shown to be the cause.** It went from 3.4.9 to 3.4.10 on `dev` that day, and the failing head carried it. The stalls below go back to November, on 3.4.9, and 24,000 six-request rounds here on 3.4.10 had no failed round. Whether the update changed the odds of a third loss was not measured.

**The retry.** `ClerkAuthGateway.provisionFromClerk` runs `ensureClerkUser` through the shared `retry` with `DEFAULT_RETRY_OPTIONS` and `isPostgresDeadlock` (`src/adapters/gateways/clerk-auth-gateway.ts`). That is three attempts with pauses of 100 ms and 200 ms and no jitter (`src/adapters/shared/retry-defaults.ts`). The third loss is thrown.

**The cause in Postgres.** This is the challenging agent's reading of PostgreSQL 16's source (`execIndexing.c`, `nbtinsert.c`, `nodeModifyTable.c`), with its measurements.

- `upsertOnce` ran `INSERT … ON CONFLICT (clerk_user_id) DO UPDATE` (`src/adapters/repositories/drizzle-user-repository.ts`). The table has a second unique index, `users_email_uq`. Because the statement names a conflict target, its insert checks every other unique index in full: it waits there on a conflicting transaction while its own insert is still unfinished.
- The cycle takes three requests. The first has committed the row. The second updates it; when Postgres cannot keep that update on the row's own page, it writes new index entries, and waits on the third request's unfinished insert. The third, inside that insert, waits in the `users_email_uq` check on the second's transaction.
- The Postgres log shows that pair in each deadlock: one statement "waits for ShareLock on speculative token" of the other's transaction, and the other "waits for ShareLock on transaction" of the first.
- On the old statement, 1,500 six-request rounds gave 26 deadlocks with 328 such off-page updates. With the table vacuumed every 20 rounds they gave no deadlock, one off-page update and 847 aborted transactions, which are BUG-320's race. So the deadlock rate follows how full the table's pages are.

**CI history.** On 2026-12-11 the filing session read the six-request test's own duration from the log of each of the 259 completed CI runs from 2026-11-25 to 2026-12-11. In 247 the test passed and its duration is printed. The other 12 runs failed or were canceled, and their logs do not show the test running.

- 197 of the 247 took under 1.3 seconds, and 7 took 1.3 to 1.6 seconds.
- 43 took 1.6 seconds or more. Of those, 15 took 2.6 seconds or more, 5 took 3.6 seconds or more, and 2 took 4.6 seconds or more; the longest was 4,892 ms.
- The longer durations sit about a second apart, which is the deadlock wait. So the reading is that a run at 1.6 seconds or more held at least one deadlock: about one run in six. This too is inferred from durations.

**An earlier failure.** A local full gate on 2026-10-15 failed on this test with "Test timed out in 10000ms". BUG-332's retry, written on 2026-10-08, was in that tree. BUG-332's record, closed eight days after the failure, does not mention it. The log is the session's own saved gate output, which is not in the repository.

**A second exposed test, and a caller with no retry.** `tests/integration/user-repository.integration.test.ts`, "ends concurrent first-time upserts for one new user with one row and no error", runs six sessions for 20 rounds with nothing above the repository to retry a deadlock. In the challenging agent's run of that shape, 43 of 3,000 rounds on an unvacuumed table rejected a request with SQLSTATE 40P01, and none did on a vacuumed one. The `user.updated` webhook calls the same upsert, also with no deadlock retry (`src/adapters/controllers/clerk-webhook-controller.ts`).

**Local measurements before the fix, 2026-12-11.** A temporary test, not in the tree, in the contract test's shape: a number of first requests for one new user, each on its own connection, released together. It ran against this clone's test database, Postgres 16.15 from the image CI uses, with `deadlock_timeout` at its default. Deadlocks are counted from the Postgres log.

|Requests|Rounds|Deadlocks|Rounds over 0.5 s|Longest round|Failed rounds|
|---|---|---|---|---|---|
|2|3,000|0|0|70 ms|0|
|3|3,000|4|4|1,126 ms|0|
|4|3,000|10|9|2,127 ms|0|
|6|3,000|72|53|5,223 ms|0|

- **Six requests, every run that day:** 24,000 rounds, 642 deadlocks, no failed round. In the 9,000 rounds that counted losses for each request, 140 requests lost once, 6 lost twice and none lost three times.
- **Chains.** Within one round the deadlocks come one after another, about a second apart. Up to five were seen in one round, and one request was the victim twice in such a chain.
- **Two requests** produced 1,144 `users_email_uq` errors in their 3,000 rounds, which is BUG-320's race and its retry at work, and no deadlock.
- **The local rate is higher than CI's:** about 2.7 deadlocks in 100 rounds here, against about 0.2 by the durations above. The table here held the dead rows of long runs, which is what the cause above needs.

**Two candidate fixes, measured the same way before building,** with six requests and 3,000 rounds each:

- The upsert under the Clerk tombstone advisory lock, in one transaction: no deadlock and no `users_email_uq` error.
- `INSERT … ON CONFLICT DO NOTHING` first, then the old upsert: no deadlock and no `users_email_uq` error. The challenging agent's median round took 6 ms this way, against 8 to 9 ms for the old path.

**CI since the fix, read 2026-12-22.** The fix reached `dev` on 2026-12-12 at 05:05 UTC. Since then 68 CI run attempts had completed, not the 100 the first check asked for. The logs of 56 show the test's duration: 40 took under 1.3 seconds, 15 took 1.3 to 1.6 seconds, and one took 2,226 ms. The other 12 failed or were canceled and show none.

- **The 2,226 ms run had the fix** (2026-12-14, a pull request's branch), and its whole integration step was no slower than usual. Whether it held a deadlock cannot be told: the retry hides one, and the log keeps only the duration.
- **A duration is not proof either way.** On 2026-12-22 a temporary test ran 418 six-request rounds through the session gateway, on this Mac under a load average near 30. No transaction aborted, and Postgres counted no deadlock. Yet 93 rounds took over 0.5 seconds, 10 took a second or more, and the longest took 2,071 ms. So the inference above, that a run at 1.6 seconds or more held a deadlock, can be wrong for a slow machine.
- **So the test now watches for the abort itself.** It fails on any transaction or savepoint that aborts, and names its SQLSTATE; 40P01 is the deadlock. With the old upsert put back, it failed in 3 of 3 runs, on 23505. With the fix it passes.
- **Negative controls on local Postgres, 2026-12-22.** A temporary copy of the six-request test forced two provisioning transactions to take advisory locks in opposite orders. The gateway retried successfully, all six requests succeeded and one row remained, yet the abort assertion failed on 40P01. A separate statement timeout failed the test on 57014. Neither control counts toward the 100 CI runs.

## Impact

- **A new user's first visit.** When three or more first requests run together and deadlock, one of them waits a second or more for each attempt it loses, and the page waits with it. A request that loses three times fails, and the user sees an error. A reload succeeds, because the row exists by then. Nothing is lost or corrupted: an aborted attempt rolls back.
- **How often this happened in production is not known.** Two first requests at once have probably happened there: BUG-320 came from two production errors that such a race best explained. Two alone did not deadlock in 3,000 local rounds. Sentry, read on 2026-12-13, holds none from 2026-11-13, where its 30-day retention starts; the weeks from 2026-10-23 to then are out of reach (Verification). BUG-332's last reading, to 2026-10-23, counted no "Failed to ensure user row" event, and traffic is light. A stall that ends in success reports nothing.
- **CI and the local gate.** About one CI run in six carried the stall. One of the 248 CI runs of the test in the history above failed, counting the failed attempt, and one local gate failed in October. Each failure costs a re-run, and the re-run rule asks for the cause on the pull request first.

## Options

1. **A longer or jittered retry.** More attempts, or random pauses, so that retried requests do not come back together. A third loss becomes rarer. The deadlock stays, and so do its one-second waits: with the chain of five seen above, a request could wait five seconds and still succeed.
2. **Provision under the Clerk tombstone advisory lock, in one transaction.** This was BUG-332's option 2, and it is DEBT-502 item 2's shape. First requests for one Clerk user then run one at a time. Measured: no deadlock. It adds a lock to every provisioning and every billing refresh. Its order against the deletion path has to be proven, which is why DEBT-502 item 2 pairs it with the tombstone check and two interleaving proofs, and schedules it after items 3 and 1.
3. **Split the statement: update the row if it exists; otherwise insert with `ON CONFLICT DO NOTHING`; and run the old upsert only when that inserts nothing.**
   - Why the insert ends the deadlock. With no conflict target, Postgres treats every unique index alike during the insert: it notes a possible conflict and does not wait on another transaction while its own insert is unfinished. That wait was the third request's half of the cycle. An update may still wait on an unfinished insert, but the insert no longer waits on the update, so the cycle cannot close. One request inserts. The others insert nothing and go on to the upsert, which finds the row and updates it.
   - Why the update comes first. It locks an existing row at once, as the old statement's own update did, so a deletion that arrives during provisioning waits for it. The first build ran the insert first; "The fix" below says what review found.
   - It takes no lock the old statement did not take, and changes no error handling. An email that another identity's row holds still fails as before (BUG-284): in the challenging agent's run on the first build, 6,000 of 6,000 such attempts got "Email is already associated with another identity".
   - Cost: none for an existing row, which is one statement as before. A new user's first request is two statements, and a request that loses the insert is three.
   - What it leaves.
     - Another identity's row holds the email: the old upsert inserts as it did, with the old waits. Two requests that are both moving the email off a stale row can still collide on `users_email_uq`, and BUG-320's retry absorbs it. The reviewing agent reasoned this from the code; it was not run.
     - A deletion that commits before provisioning's first statement, or while that statement waits for it: provisioning then inserts the row again. The old statement did the same. That is DEBT-502 item 2's.
     - A deletion that commits between a losing request's insert and its upsert: the upsert inserts the row again. The old statement could do the same within itself, between finding the row and locking it; here the gap is one round trip wide, and only for a request that lost the insert. It takes a user deleted during their own first requests, and DEBT-502 item 2's lock closes it. With a deletion injected at the same point of the first build, 4 of 2,000 rounds ended in "User could not be upserted due to a uniqueness constraint", BUG-320's no-owner case, which is not retried by design.
     - A deadlock the old statement already had: a request moving the email off a stale row holds that row and waits on a new identity's unfinished insert in the upsert, which waits on the request. The reviewing agent reasoned it from the code; it was not run. The session gateway's retry covers it.
   - BUG-320's record weighed a nearby shape, the same insert followed by an explicit update and ownership check, and passed over it as "a larger restructure of a guarded path". This option keeps that path: the old upsert and its error handling are untouched, and the update is the upsert's own.
4. **Leave it,** and re-run CI when the test fails. The first-visit stall stays, and so does about one failed CI run in 250.

## Resolution (decided)

Option 3, chosen by the filing session on 2026-12-11 and built in the pull request that filed this record, after a second agent challenged the record. It is an engineering choice: it changes no price, text or policy.

- It removes the cause in the statement, for every caller of `upsertByClerkId`: the session gateway, the billing refresh and the `user.updated` webhook.
- Option 2 stays with DEBT-502 item 2. Its reason there is the race with deletion, not this deadlock, and this record does not move it ahead of items 3 and 1.
- BUG-320's and BUG-332's retries stay as defense, as DEBT-502's note of 2026-10-17 asks. Since the first requests no longer collide, no test against Postgres fails if either retry is removed: the unit tests with scripted faults are what hold them.
- It is P3 where BUG-320 and BUG-332 were P2: the retry already absorbed nearly every deadlock, a failure took three losses by one request, and a reload recovered.

**The fix.** `DrizzleUserRepository.upsertOnce` runs up to three statements in one transaction. It updates the user's row and returns it. With no row, it inserts with no conflict target and returns the row it inserted. Only when that inserts nothing does the old upsert run.

- **Red first, for the deadlock.** A new test in `tests/integration/user-repository-concurrency.integration.test.ts`, "aborts no transaction when concurrent first-time upserts race for one new user", watches each session's transactions and savepoints, since the repository retries some aborts itself. Half its sessions upsert inside an outer transaction, as the webhook does. On the old code it failed in 3 of 3 runs, with one to three transactions aborted on SQLSTATE 23505, and it failed the same way with every session inside an outer transaction. With the fix it passed in 3 of 3.
- **Red first, for the deletion.** The first build ran the insert first. CodeRabbit's review found that this left an existing row unlocked after that statement, where the old statement locked it at once: a deletion could commit before the upsert, which then inserted the deleted user's row again. A second test in that file, "holds an existing user row from its first statement, so a deletion during provisioning leaves no row", pauses provisioning after its first statement and deletes the user from another session. On the first build it failed in 3 of 3 runs, with the row re-created. It passes on the old code and, 3 of 3, on the fix, which gained the update for it.
- **The built fix under load,** on the unvacuumed table. Six first requests for 3,000 rounds through the session gateway: no deadlock, no aborted transaction, and no round over 62 ms, with 884 off-page updates. Six concurrent provisionings of an existing user, each observing a different email, for 3,000 rounds: no deadlock, no aborted transaction, and no round over 116 ms. The old code, the day before, is the last row of the table above.
- **Both concurrency tests now report each rejection's SQLSTATE,** so a later failure names its cause. A mapped uniqueness conflict carries no cause, and reads "SQLSTATE none".
- **Reviews of the built change.** A second agent read each build against PostgreSQL 16's source and traced every caller. Neither reading found a case where the code returns a different row, writes different data or raises a different error than the old statement. The first reading did not find the deletion gap; CodeRabbit did. The second, of the fix as it stands, found no new deadlock and no defect, and its corrections to comments, tests and this record are applied.

The pull request gives the run and commit IDs behind the evidence.

Corrected 2026-12-11, after the challenge: the cycle needs an off-page update, so option 3's reason was rewritten; the driver update is "not shown", not ruled out; the second test and the webhook were added; CI durations are the test's own, not its file's; and the fix moved into this pull request, as the records rule asks. After the review of the built change: what the fix leaves to BUG-320's retry, and that only unit tests now hold the two retries.

Corrected 2026-12-12, after CodeRabbit's review: the insert-first build left an existing row unlocked between its statements, so the fix now updates first; option 3, the fix and its measurements were rewritten.

Corrected 2026-12-13: the Sentry box asked for a count from 2026-10-23, where BUG-332's reading ended. Sentry keeps 30 days, so those weeks were out of reach when this record was filed. The box now asks for what Sentry holds, and the gap is stated in Impact. With that count recorded, the status is Open, not Verifying: what remains, the CI count, needs neither promotion nor production.

Corrected 2026-12-22: the CI check counted durations, which cannot tell a deadlock from a slow machine. Its result is recorded, and the test now fails on the aborted transaction itself, which the remaining check counts.

## Verification

- [x] Two integration tests, each red first, as above.
- [x] The six-request contract test reports each rejection's SQLSTATE.
- [x] The fake's register covers the change: `docs/guides/testing/fake-contracts.md` lists the three-statement upsert under the unique-index concurrency that `FakeUserRepository`'s waiver excludes.
- [x] The built fix, measured under the load that deadlocked the old code, as above.
- [x] Promoted to `main`: #1840, merged 2026-12-12, after the gated billing run passed on the dev preview. Its first page load provisioned one row for the run's new account. Production served it from 20:46 UTC.
- [x] The six-request test's CI durations since the fix, as Evidence records: one of 56 at 1.6 seconds or more, against 43 of 247 before. The check asked for none in 100, so it was not met, and a duration cannot say why.
- [x] The six-request test fails on any aborted transaction, red first against the old upsert.
- [ ] 100 CI runs of that test after this change reaches `dev`, with no aborted transaction, are recorded here. A run that has one fails, and names its SQLSTATE; a 40P01 reopens the search for the cause.
- [x] Sentry, read-only: the count of "Failed to ensure user row" events over what Sentry still holds after 2026-10-23 is recorded here. Read 2026-12-13: none, in either project, from 2026-11-13 to 2026-12-13. Sentry keeps 30 days, and the oldest event it returned was from 2026-11-13.

## Related

- BUG-332, closed: the deadlock and its retry. This record continues it.
- BUG-320, closed: the two-request race on `users_email_uq`. The fix removes it for a user whose email no other row holds; its retry covers the rest.
- DEBT-502 item 2: provisioning under the tombstone lock, for the race with deletion.
- DEBT-503 item 1: its contract test is the one that showed this.
- BUG-284: the identity rule the unchanged upsert keeps.
