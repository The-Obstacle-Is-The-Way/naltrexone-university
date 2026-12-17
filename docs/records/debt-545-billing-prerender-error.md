# DEBT-545: Builds Without Clerk Print the Billing Page's Sign-In Error

**Status:** Open
**Priority:** P4
**Date:** 2026-12-14

---

## Summary

A build with `NEXT_PUBLIC_SKIP_CLERK=true` prints `Error [ApplicationError]: User not authenticated` twice while it generates static pages, and then passes. CI sets that flag for Dependabot pull requests that reach the Build step. The error is not caused by whatever the pull request updates, and it reads as if it were.

## Evidence

- CI's Build step sets the flag to `true` when the Clerk publishable key secret is empty (`.github/workflows/ci.yml`), which it is for Dependabot.
- Two Dependabot builds printed the error twice during "Generating static pages", and their Build steps passed: #1810's on 2026-12-11, on `next` 16.4.6, and #1851's on 2026-12-14, on `next` 16.5.1. #1851's 2026-12-16 build on 16.5.2 did the same. Each trace names `requireUser` in `src/adapters/gateways/clerk-auth-gateway.ts`, called from a line of `loadBillingData` in `app/(app)/app/billing/page.tsx`.
- A build with the flag `false` printed none: #1854's, on 2026-12-14.
- The cause is read from the code, not tested. `BillingPage` starts `loadBillingData()`, then awaits `awaitRequestBoundary()`, and only after that awaits the data. With Clerk skipped there is no session, so `requireUser` rejects. During a prerender, `connection()` in the installed `next` 16.5.2 returns a promise that never resolves, so the page never reaches the line that awaits the data, and nothing handles the rejection.
- The three other pages that hold the boundary as a promise (`history`, `practice/[sessionId]` and `questions/[slug]`) start no data read before it. The order came in with DEBT-348's change of 2026-04-03.

## Impact

- The errors in these successful builds obscure whether an update introduced a problem.
- Production is not affected: `lib/env.ts` refuses the flag there.

## Options

1. **Start `loadBillingData()` after the boundary,** as the sibling pages do.
2. **Keep the early start and attach a handler to the promise** before awaiting the boundary. It keeps an order no other page has.
3. **Leave it.** Rejected: the next reader of a Dependabot build meets the same two errors.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-14 after a second agent's challenge. The page's test `starts searchParams before billing data resolves` asserts the early call, so it changes with the fix.

## Verification

- [ ] Red first: with `awaitRequestBoundary` held unresolved, `requireUser` has not been called; once it is released, the page renders the subscription.
- [ ] One build command, run with `NEXT_PUBLIC_SKIP_CLERK=true`, prints the error before the fix and not after it.

## Related

DEBT-348, whose change set the order.

Corrected 2026-12-17: checked the prerender path on Next.js 16.5.2 and limited the CI claim to runs that reach Build.
