# BUG-389: One Timeout in the Clerk Middleware Table Test Fails the Tests After It

**Status:** Resolved — the table test stops its loop on Vitest's abort signal, and the suite waits for its last call (#1816); every check recorded 2026-12-06
**Priority:** P4
**Date:** 2026-12-06

---

## Summary

`lib/clerk-backend-call-limit-sdk.test.ts` runs Clerk's real middleware 1,344 times in one test: "leaves no Backend API call uncounted, across session and client cookies". On a loaded machine that test can run past the 10-second test timeout set in `vitest.config.mts`. Vitest then failed it and moved on, but its loop kept running, and tests after it failed too: 7 to 14 of them in the runs below. One slow test read as many failures in BUG-323's limiter suite, which looks like a Clerk SDK regression and stops the pre-push hook.

Corrected 2026-12-06: the cause covers calls leaking both ways between the tests that share the `fetch` stub, and the first fix's bound was measured rather than assumed. It still leaked into the next test, so the fix also waits for the last call.

## Evidence

- **The table.** Its nested loops cover 7 plain session cookies, 6 suffixed ones, 4 × 4 `__client_uat` pairs and 2 suffixes: 1,344 calls of `clerkAndLimiterOn`. Each call stubs `globalThis.fetch` with `vi.spyOn`, records the Backend API paths Clerk calls, sets two environment variables and runs `clerkMiddleware`.
- **Seen twice on 2026-12-06, under load.** These are reported from those runs, which cannot be repeated.
  - A full `pnpm test --run` at 17:09Z, at a load average of about 50 from another clone's gate and a backup. The table test failed at 10,008 ms, and 7 tests after it failed. Run alone minutes later, the file passed 39 tests in 1.4 seconds.
  - Another clone's pre-push hook at 17:10Z, at a load average of 59: the table test's timeout, then 9 failures. Run alone at 17:12Z, it passed.
- **Reproduced** with `pnpm test --run lib/clerk-backend-call-limit-sdk.test.ts --testTimeout=200` on the unchanged file. Each time the table test failed at 201 ms and the tests after it failed in 5 to 8 ms each, too fast to be timeouts: 8 of them in one run, 14 in another.
- **The cause.** In `@vitest/spy` 5.1.1, `spyOn` returns a function that is already a spy as it is (`if (isMockFunction(originalImplementation))`). So the abandoned loop and the tests after it shared one `fetch` stub, and each set that stub's implementation in turn. A call could then be recorded into the wrong test's list, in either direction:
  - A test that expects Clerk to call its Backend API saw no call: for example all four "counts %s" rows, and "refreshes the same expired token when handed its refresh cookie".
  - A test that expects no call saw the loop's call. In the 17:09Z run, 3 of the 7 failures were "leaves no refresh uncounted for %s before the boundary" rows, each failing with "expected [ '/v1/sessions/sess_sdk/refresh' ] to deeply equal []".
  - A test that expects no call could also pass with its `paths` check weakened, while the run was already red.

## Impact

Seen locally only; CI was not searched for it. The clones share one development Mac, which by another session's report also runs a second repository's CI. When that Mac was loaded, one timeout became as many as fifteen failures. Each cost a diagnosis, and the pre-push hook refused the push. No production code was involved.

## Options

1. **Stop the loop when Vitest abandons the test.** Vitest 5 gives each test an `AbortSignal`, aborted when the test times out (`TestContext.signal`). The table test calls `signal.throwIfAborted()` at the top of its innermost loop, so later iterations stop. Alone, this left the call already in flight free to record into the next test: in 3 of 10 forced-timeout runs, "counts a genuine session before a forged one of the same name" failed too.
2. **Option 1, and wait for the last call.** The table test keeps its latest call in `tableCallInFlight`, and the suite's `afterEach` awaits it before restoring the stubs, so the next test starts only after that call has finished.
3. **Split the table** into smaller tests, for example one per plain-cookie kind (192 calls each). Each test is shorter, but a timeout can still leave a loop running.
4. **Accept it.** It needs a timeout, which needs heavy load.

## Resolution (decided)

Option 2, chosen by the filing session on 2026-12-06 as an engineering choice, and built in #1816 at the owner's choice to ship the fix with the record. The table test's coverage is unchanged, and no per-test timeout is added (`.claude/rules/testing.md`, Test Quality item 7). `--testTimeout` is only the reproduction's one-off flag. The code comments in the test say why the loop checks the signal and why `afterEach` waits.

## Verification

- [x] Before the fix, a forced-timeout run failed the table test and 14 tests after it.
- [x] With option 1 alone, ten forced-timeout runs failed the table test and, in 3 of them, the next test.
- [x] With option 2, ten forced-timeout runs each failed the table test alone: 1 failed, 38 passed.
- [x] The file passes 39 of 39 at the configured 10-second timeout.

## Related

- BUG-323 (closed): the limiter this suite checks.
- DEBT-503: item 4's step 2 added this suite.
