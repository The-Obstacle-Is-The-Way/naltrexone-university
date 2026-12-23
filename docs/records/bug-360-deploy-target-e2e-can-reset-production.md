# BUG-360: Deploy-Target E2E Can Reset Production

**Status:** Verifying — the owner's pre-sale read for the E2E email; due 2026-12-29
**Priority:** P3
**Date:** 2026-10-18

---

## Summary

The old `ALLOW_NON_LOCAL_DATABASE_URL` override let E2E and integration tests connect to remote databases, production included. E2E's global setup wrote to its target before it checked that the target held the test fixtures.

Even with the override off, only the E2E code's own connections refused a non-local database (#1584). The app server Playwright started connected to whatever `DATABASE_URL` named, and its health probe wrote there before setup ran.

## Evidence

Checked against `dev` on 2026-12-22.

**What E2E setup writes.** The preflight requires a Stripe test-mode key, which works beside any database. Then, in order (`tests/e2e/global.setup.ts`):

1. `seedTestSubscription` upserts `users` by email, so a row holding the E2E email is rebound to the test Clerk user. It retrieves any stored customer with the test key. A live-mode customer should fail that retrieval and stop setup ([Stripe's documented behavior](https://docs.stripe.com/keys), not run). Setup upserts `stripe_customers` unless the stored customer is undeleted and tagged for this E2E owner. It upserts `stripe_subscriptions` unless it reused that customer and the local subscription is active and unexpired.
2. `runE2EUserStateReset` stops if either placeholder fixture is missing. Otherwise it publishes both, whether or not they were withdrawn or a content release is active.
3. It deletes the user's attempts, bookmarks, practice sessions and idempotency keys, and inserts a new baseline.

**Where the opt-in is read.**

- `e2eDatabaseTargetRefusal` (`tests/e2e/helpers/e2e-database-target.ts`), which guards every connection the E2E code opens and the preflight. It keeps its own list of loopback hosts beside the shared `isLoopbackHostname`.
- `assertExistingE2EDatabaseTarget` (`scripts/test-lanes/e2e-local-orchestrator.ts`), for `pnpm test:e2e` with `E2E_USE_EXISTING_DATABASE`.
- `tests/integration/setup.ts`, through `integrationDatabaseHostProblem`.
- A copy of that check in `tests/integration/helpers.ts` and in the `actions.stripe`, `db` and `tag-taxonomy-census` suites. The copies decide nothing: `setup.ts` runs before every suite of `vitest.integration.config.mts`, the only configuration that runs these files.

**The app server.** `playwright.config.ts` loads `.env.local` and starts the server with that `DATABASE_URL`, unchecked. Playwright polls `/api/health` before setup runs, and each probe upserts a `rate_limits` row. A `--no-deps` run skips setup and its guard, so whatever its specs do through the app is written too. With `DATABASE_URL` unset, `next build` and `next start` would read `.env.production.local` or `.env.production`, which Playwright never loads. Four of the five clones that have an `.env.local` name one shared Neon host in it, so that is where a direct `pnpm exec playwright test` writes.

**Nothing uses the remote mode.**

- CI and the hosted Checkout smoke run against `localhost`, and `pnpm test:e2e` and `pnpm test:integration` resolve `127.0.0.1`. No workflow, package script or QA procedure sets the opt-in.
- Its old purpose, catching a deployed database behind the migrations, is gone: deploys migrate before they build.
- A remote target must already hold both fixtures, and no seed command adds them to one (BUG-353).
- Only documents describe it: the E2E and integration testing guides, the deployment procedure, `docs/architecture/environments.md` and `scripts/README.md`.

**Not checked:** whether production holds the E2E email. No placeholder was published there on 2026-11-11 (BUG-353).

## Impact

With the opt-in, a mistaken target can cost production the Clerk binding of a row with the E2E email. If the Stripe step succeeds it can replace the subscription. Only if both fixtures exist can the reset republish them and delete the user's practice data. An integration run writes test rows to its target. Without the opt-in, a direct Playwright run can still write to the database `.env.local` names.

## Options

1. **Refuse every non-local target,** the app server's included, and delete the remote mode and its guide text.
2. **Compare the target with production's resolved database identity,** and fail closed. Aliases, pooling endpoints and copied credentials make that hard to prove.
3. **Stamp a production marker** through the managed migration path, and refuse marked databases. Copied and missing markers each need a rule.

## Resolution (decided)

Option 1, decided on 2026-11-15 by the reviewing session, at the owner's delegation of engineering calls for that review. Nothing runs the remote mode, so deleting it covers the risk with the least code. Options 2 and 3 would add machinery to keep a mode nobody uses.

- **One E2E rule.** The opt-in and its remedy text go. The guard, the passthrough and the server check below share one refusal, built on `isLoopbackHostname`. `E2E_USE_EXISTING_DATABASE` stays, because CI uses it with `localhost`.
- **The app server.** Playwright runs the check as its first command, with no URL to probe. It must succeed before Playwright probes the app, builds it or starts it. This keeps `playwright.config.ts` importable in unit tests with whatever `.env.local` holds. The command and passthrough refuse an unset or non-local `DATABASE_URL` and a non-local `NEXT_PUBLIC_APP_URL`. Next receives the suite's app address even when it defaults to loopback.
- **The database address.** Both lanes use `parseTestDatabaseUrl` before the host check. It rejects ambiguous addresses where the URL parser sees one local host but postgres.js can try more than one.
- **One integration rule.** `integrationDatabaseHostProblem` loses its override, `setup.ts` applies it, and the four copies go. `INTEGRATION_USE_EXISTING_DATABASE` stays, for CI.
- **Documents.** The deploy-target and override passages go, and `scripts/README.md` states the one local-only rule.

**Out of its reach.** A host check cannot identify a tunnel or the database behind another process on a local port. Once both addresses pass, Playwright probes the local app address. It refuses to reuse a server that answers the first probe as ready, but another process on that port can still answer later probes. Use the clone's own ports and check that the app port is free.

## Verification

- [x] Red first: with the old opt-in set, a remote database is refused by the E2E guard, the preflight, the reset, the passthrough and the integration setup, each before it connects.
- [x] Red first: the server check refuses an unset, malformed or remote `DATABASE_URL` and a remote `NEXT_PUBLIC_APP_URL`, never printing the URL's credentials. The passthrough refuses that address too. `playwright.config.test.ts` pins that the server command runs it first, in CI and locally.
- [x] A direct `--no-deps` run with a refused database and a local server returning 503 then 200 ran a synthetic spec when the check shared the app command. With the separate check, it exited 1 before any probe, build or spec. An app address outside loopback was refused both from the shell and from `.env.local`.
- [x] Both lanes failed their new ambiguous-address tests before the shared parser and passed afterward. The driver listed two hosts without connecting. A local Next environment check also confirmed the app can no longer take its fallback address from `.env.production.local`.
- [x] Local and CI E2E and integration still pass (#1882). Promoted on 2026-12-22 (#1886).
- [ ] The owner runs a read-only check in production for a `users` row with the E2E email, and for `stripe_customers` or `stripe_subscriptions` rows linked to it, and records the result here. It shows only whether such rows exist now, so it rides on the owner's pre-sale production reads and does not block the fix.
- [x] Declined 2026-11-15 by the reviewing session, under the same delegation: a production check for the two fixture rows. Option 1 removes the remote mode.

## Related

- BUG-353: the explicit seed flag, and the 2026-11-11 finding that no placeholder is published in production.
- DEBT-532: closed; its database-target "second rule" item moved here.

Corrected 2026-11-15: option 1 replaced the lapsed 2026-10-25 owner decision on a fence, and the integration lane joined the scope.

Corrected 2026-12-22: cited functions, checked the four integration copies and narrowed the impact of setup. Review also found that an app probe could finish before the check and that the driver could read a second database host. Both fixes carry out option 1.
