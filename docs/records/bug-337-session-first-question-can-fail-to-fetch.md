# BUG-337: A Session's First Question Can Fail to Load With "Failed to Fetch"

**Status:** Open — closes as Resolved: 188 consecutive clean required CI E2E runs by 2026-11-28, with E2E's `__client_uat` keeper in place; the cause was never found
**Priority:** P3
**Date:** 2026-10-11

---

## Summary

In required E2E on CI, a practice session's page loaded, then its first question
(or a standalone question's choices) failed with the page's own error state,
"Failed to fetch", with Try again. The traced cause is specific to Clerk's
development instance: requests carrying a live session token arrived with a
signed-out `__client_uat` of "0", and Clerk's middleware answered with a
cross-origin handshake redirect that the page's fetch could not complete.

Clerk JS writes that cookie from the page only on development instances, so
production does not take this path. That rests on a read of Clerk JS 6.41.0,
while the current `@6` release is 6.48.1, and Clerk's server behavior was not
checked. What leaves Clerk JS with a client that has no signed-in session while
the session is live was never reproduced. Since
2026-11-08, E2E keeps the signed-in value while a session cookie is present, a
mitigation that a clean-run count in CI judges.

## Evidence

- **Frequency.** A census of required CI E2E from 2026-10-09 to 2026-11-08 found
  this page error in 10 of 593 completed executions (1.69%), the last on
  2026-10-24. That rate sets the closing threshold.
- **The signature,** from the first traced recurrence (2026-10-22, #1591's CI)
  and three later traces (2026-10-23 twice, 2026-10-24):
  - a test's navigation left a page after its Clerk JS received
    `/v1/environment` and before `/v1/client` answered;
  - about 320 ms after the new document, its first server action and its RSC
    prefetches went out with both `__client_uat` cookies "0" beside a live
    `__session`, while the cookie jar held a numeric value before and after;
  - each drew a 307 to Clerk's development host, `auth=signed-out
    reason=session-token-but-no-client-uat`, and failed there with
    `net::ERR_FAILED`, which the page reports as "Failed to fetch".
- **The writer.** In Clerk JS 6.40.0 through 6.41.0, read on 2026-11-08,
  `setClientUatCookieForDevelopmentInstances()` is the only code that writes
  these cookies from the page. It runs at load, after each environment fetch,
  each token update and sign-out, only on a non-production instance, and writes
  "0" when the client has no active or pending session.
- **Not reproduced.** Three local probes on 2026-11-08 (a held `/v1/client`, a
  failed one, and the census's navigation precondition, 26 of 26 runs) left both
  cookies numeric.
- **Earlier captures** (2026-10-11 and 12) had a different trigger,
  `dev-browser-missing`, from Clerk JS's dev-browser cookie rewrite. BUG-333's
  option 9 fixed it.
- **Aborted reads are not this bug.** Read actions that end `net::ERR_ABORTED`
  around a navigation also appear in passing runs; BUG-376 found the E2E
  browser can report a completed response as aborted.

## Impact

- **Users:** none known. The traced trigger needs a development instance.
- **Tests:** a required E2E run can fail on it.

## Options

1. Reproduce the "0" locally, then fix the window test-first. Tried; not
   reproduced.
2. Keep the signed-in value in E2E, and let CI's clean-run count judge it.
   Chosen.

## Resolution (decided)

**2026-11-08: mitigate in E2E.** `tests/e2e/helpers/clerk-client-uat-cookie.ts`,
installed beside BUG-333's cookie keeper, ignores each removal of a
`__client_uat` cookie, and each "0" written to one, while a session cookie is
present. Its unit test failed first. `signOut()` removes the session cookie
before it writes "0", so sign-out still works. A session that ends another way
keeps its old value until its token expires, and the server then answers
`session-token-expired-*`; no E2E flow ends a session that way.

**Reading a recurrence.** On a page error, the E2E trace prints
`[E2E_CLERK_AUTH_TRACE]` (`tests/e2e/helpers/clerk-auth-trace.ts`) with each
failed request, redirect status, Clerk reason and numeric `__client_uat`;
`startSession`'s error names the failed actions. A "0" means another writer, or
one written before the session cookie appeared, which the keeper lets through
and which stays until a numeric write replaces it; a numeric value with
`session-token-but-no-client-uat` means another trigger;
`session-token-expired-*` may be this trigger, held by the keeper. A failed
request's cookie fields can be unavailable, which proves nothing; only its
redirect's response line shows what was sent.

No separate report goes to Clerk (decided 2026-11-29 at the owner's delegation): the "0" was never reproduced, so there is nothing to hand them. For BUG-333 the owner chose on 2026-11-15 to add evidence to clerk/javascript#10411.

## Verification

- [x] The trigger is traced (2026-10-22): a server action and four RSC fetches
      answered 307 with `session-token-but-no-client-uat`.
- [x] The keeper lands with a failing test first (2026-11-08, #1655).
- [x] **No page error in 178 consecutive required CI E2E runs over at least
      seven days after the keeper** (`N ≥ 3/p`, `p = 10/593`). Met by
      2026-11-28: the `CI` runs created from 2026-11-14 00:05Z to 2026-11-28
      23:07Z made 301 executions, re-run attempts included, and 190 of them
      started E2E. 188 passed in a row, the first starting E2E at 2026-11-14
      02:32Z and the last ending at 2026-11-28 23:24Z, with no "Failed to
      fetch" page error and no `[E2E_CLERK_AUTH_TRACE]` in any log, and each
      tested a revision that contains the keeper. The other two were canceled
      before an E2E result. One passing log holds four "Failed to fetch"
      lines, all apt-get mirror warnings from the Playwright install. Six
      passing logs hold one aborted read each (`net::ERR_ABORTED`), which
      does not reset the count. The earlier count, 58 from 2026-11-08 23:22Z
      to 2026-11-15, overlaps this one by a day.
  - Count only `CI` workflow executions whose E2E step ran, whose tested
    revision contains the keeper (a5795c0f), and in which every spec that
    calls `startSession` (`tests/e2e/helpers/session.ts:302`) got past it.
    Others neither advance the count nor reset it: skipped, canceled and
    local runs, and any that stopped or failed before every such spec got
    past `startSession`.
  - A recurrence resets the count, and its trace is the next action, even when
    it stopped `startSession`: that page error is this record's failure, so it
    takes precedence over the exclusion above, which covers other failures. An
    aborted read without the page error does not reset it.
  - **Closing:** closed as Resolved on 2026-11-29. **The cause was never
    found.** The count cannot separate the keeper from Clerk JS's releases
    since 6.41.0 (6.42.0 to 6.48.1 by 2026-11-28), which the app loads from
    Clerk's CDN as `@6`. A recurrence files a new bug; the E2E guide's Clerk
    trace section says how to read its trace.

## Related

- BUG-333: Clerk JS's dev-browser cookie race and its keeper.
- BUG-330: E2E's testing token.
- DEBT-521: Clerk JS stays floating (decided 2026-11-15).

Corrected 2026-11-15: counted the clean runs after the keeper (58 by 2026-11-15); Clerk JS had moved past 6.41.0; DEBT-521 decided to keep Clerk JS floating; restored two caveats from the old text: Clerk's server behavior was not checked and the production claim rests on a read of 6.41.0, and other runs neither advance the count nor reset it. Finished investigation history, the censuses, the Playwright 1.64 redirect study and the 2026-10-18 audit are in git at 34d9aea0.

Corrected 2026-11-29: the count now includes re-run attempts. Four runs had a second attempt, and one first attempt ran E2E and passed, so 190 executions started E2E and 188 passed, not 189 and 187.
