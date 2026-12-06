# BUG-389: One Timeout in the Clerk Middleware Table Test Fails the Tests After It

**Status:** Open — stop the table test's loop on Vitest's abort signal (option 1)
**Priority:** P4
**Date:** 2026-12-06

---

## Summary

`lib/clerk-backend-call-limit-sdk.test.ts` runs Clerk's real middleware 1,344 times in one test: "leaves no Backend API call uncounted, across session and client cookies". On a loaded machine that test can run past the 10-second test timeout set in `vitest.config.mts`. Vitest then fails it and moves on, but its loop keeps running, and tests after it fail too: 7 to 9 of them in the runs below. One slow test reads as many failures in BUG-323's limiter suite, which looks like a Clerk SDK regression and stops the pre-push hook.

## Evidence

- **The table.** Its nested loops cover 7 plain session cookies, 6 suffixed ones, 4 × 4 `__client_uat` pairs and 2 suffixes: 1,344 calls of `clerkAndLimiterOn`. Each call stubs `globalThis.fetch` with `vi.spyOn`, records the Backend API paths Clerk calls, sets two environment variables and runs `clerkMiddleware`.
- **Seen twice on 2026-12-06, under load.** These are reported from those runs, which cannot be repeated.
  - A full `pnpm test --run` at 17:09Z, at a load average of about 50 from another clone's gate and a backup. The table test failed at 10,008 ms, and 7 tests after it failed. Run alone minutes later, the file passed 39 tests in 1.4 seconds.
  - Another clone's pre-push hook at 17:10Z, at a load average of 59: the table test's timeout, then 9 failures. Run alone at 17:12Z, it passed.
- **Reproduced** with `pnpm test --run lib/clerk-backend-call-limit-sdk.test.ts --testTimeout=200` on the unchanged file. The table test failed at 201 ms, then 8 tests after it failed in 5 to 7 ms each, too fast to be timeouts. 9 failed, 30 passed.
- **The cause.** In `@vitest/spy` 5.1.1, `spyOn` returns a function that is already a spy as it is (`if (isMockFunction(originalImplementation))`). So the abandoned loop and the tests after it share one `fetch` stub, and each sets that stub's implementation in turn. A call can then be recorded into the wrong test's list, in either direction:
  - A test that expects Clerk to call its Backend API can see no call. All 8 failures after the table in the reproduction were of this kind, among them all four "counts %s" rows and "refreshes the same expired token when handed its refresh cookie".
  - A test that expects no call can see the loop's call. In the 17:09Z run, 3 of the 7 failures were "leaves no refresh uncounted for %s before the boundary" rows, each failing with "expected [ '/v1/sessions/sess_sdk/refresh' ] to deeply equal []".
  - A test that expects no call can also pass with its `paths` check weakened, while the run is already red.

## Impact

Seen locally only; CI was not searched for it. The clones share one development Mac, which by another session's report also runs a second repository's CI. When that Mac is loaded, one timeout became as many as ten failures in these runs. Each costs a diagnosis, and the pre-push hook refuses the push. No production code is involved.

## Options

1. **Stop the loop when Vitest abandons the test.** Vitest 5 gives each test an `AbortSignal`, aborted when the test times out (`TestContext.signal`). The table test takes `{ signal }` and calls `signal.throwIfAborted()` at the top of its innermost loop. Later iterations then stop. The call already in flight still finishes and can cross into the one test after it, so a timeout fails at most the table test and that test.
2. **Split the table** into smaller tests, for example one per plain-cookie kind (192 calls each). Each test is shorter, but a timeout can still leave a loop running.
3. **Accept it.** It needs a timeout, which needs heavy load.

## Resolution (decided)

Option 1, chosen by the filing session on 2026-12-06 as an engineering choice: the smallest change that keeps a timeout's fallout to the call in flight, without changing what the table covers. It adds no per-test timeout (`.claude/rules/testing.md`, Test Quality item 7); `--testTimeout` is only the reproduction's one-off flag.

## Verification

- [ ] Ten forced-timeout runs, as reproduced above: each fails the table test and at most the one test after it.
- [ ] The file passes 39 of 39 at the configured 10-second timeout.

## Related

- BUG-323 (closed): the limiter this suite checks.
- DEBT-503: item 4's step 2 added this suite.
