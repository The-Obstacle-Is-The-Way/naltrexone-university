# DEBT-545: Builds Without Clerk Print the Billing Page's Sign-In Error

**Status:** Open
**Priority:** P4
**Date:** 2026-12-14

---

## Summary

A build with `NEXT_PUBLIC_SKIP_CLERK=true` prints `Error [ApplicationError]: User not authenticated` twice while it generates static pages, and then passes. CI builds every Dependabot pull request that way. The error is not caused by whatever the pull request updates, and it reads as if it were.

## Evidence

- CI's Build step sets the flag to `true` when the Clerk publishable key secret is empty (`.github/workflows/ci.yml`), which it is for Dependabot.
- Two Dependabot builds printed the error twice during "Generating static pages", and their Build steps passed: #1810's on 2026-12-11, on `next` 16.4.6, and #1851's on 2026-12-14, on `next` 16.5.1. Each trace runs from `loadBillingData` in `app/(app)/app/billing/page.tsx` to `requireUser` in `src/adapters/gateways/clerk-auth-gateway.ts`.
- A build with the flag `false` printed none: #1854's, on 2026-12-14.
- The cause is read from the code and not tested. `BillingPage` starts `loadBillingData()`, then awaits `awaitRequestBoundary()`, and only after that awaits the data. With Clerk skipped there is no session, so `requireUser` rejects while the page is still waiting on the boundary, and nothing is handling that rejection yet.
- The three other pages that hold the boundary as a promise (`history`, `practice/[sessionId]` and `questions/[slug]`) start no data read before it. The order came in with DEBT-348's change of 2026-04-03.

## Impact

- Every Dependabot build's log, and any local build with the flag, carries two errors that no change in the pull request causes. They were first read as a change in `next` 16.5.0.
- Production is not affected: `lib/env.ts` refuses the flag there.

## Options

1. **Start `loadBillingData()` after the boundary,** as the sibling pages do.
2. **Keep the early start and attach a handler to the promise** before awaiting the boundary. It keeps an order no other page has.
3. **Leave it.** Rejected: the next reader of a Dependabot build meets the same two errors.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-14.

## Verification

- [ ] Red first: a test holds the request boundary open and fails if the page has called a dependency.
- [ ] A build with `NEXT_PUBLIC_SKIP_CLERK=true` prints no `User not authenticated` error: CI's build of a Dependabot pull request, or a local build with the flag.

## Related

DEBT-348 (closed; its change set the order) and DEBT-474 (Dependabot pull requests get no credentials).
