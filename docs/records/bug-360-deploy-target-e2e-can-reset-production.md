# BUG-360: Deploy-Target E2E Can Reset Production

**Status:** Verifying — promotion, then the owner's pre-sale read for the E2E email; due 2026-12-29
**Priority:** P3
**Date:** 2026-10-18

---

## Summary

`ALLOW_NON_LOCAL_DATABASE_URL=true` lets the E2E and integration lanes run against any database, production included, and neither lane can tell production from another target. With it, E2E's global setup writes to its target before it checks that the target holds the test fixtures.

Without it, the E2E code's own connections refuse a non-local database (#1584). The app server Playwright starts does not: it connects to whatever `DATABASE_URL` names, and its health probe writes there before setup runs.

## Evidence

Checked against `dev` on 2026-12-22.

**What E2E setup writes.** The preflight requires a Stripe test-mode key, which works beside any database. Then, in order (`tests/e2e/global.setup.ts`):

1. `seedTestSubscription` upserts `users` by email, so a row holding the E2E email is rebound to the test Clerk user. It then retrieves the customer stored for that user with the test key, and writes the `stripe_customers` and `stripe_subscriptions` rows unless a trusted, active one is already there. A live-mode customer should fail that retrieval and stop setup (Stripe's documented behavior, not run).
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

With the opt-in, a mistaken target can cost production the Clerk binding of a row with the E2E email. Unless that row already has a live Stripe customer, its subscription rows and practice data go too, and two synthetic questions can be published. An integration run writes test rows to its target. Without the opt-in, a direct Playwright run still writes to the database `.env.local` names.

## Options

1. **Refuse every non-local target,** the app server's included, and delete the remote mode and its guide text.
2. **Compare the target with production's resolved database identity,** and fail closed. Aliases, pooling endpoints and copied credentials make that hard to prove.
3. **Stamp a production marker** through the managed migration path, and refuse marked databases. Copied and missing markers each need a rule.

## Resolution (decided)

Option 1, decided on 2026-11-15 by the reviewing session, at the owner's delegation of engineering calls for that review. Nothing runs the remote mode, so deleting it covers the risk with the least code. Options 2 and 3 would add machinery to keep a mode nobody uses.

- **One E2E rule.** The opt-in and its remedy text go. The guard, the passthrough and the server check below share one refusal, built on `isLoopbackHostname`. `E2E_USE_EXISTING_DATABASE` stays, because CI uses it with `localhost`.
- **The app server.** The server command runs that check first, before `pnpm build` and `pnpm start`. It refuses an unset or non-local `DATABASE_URL`, and a non-local `NEXT_PUBLIC_APP_URL`, which names the app the suite drives. The check belongs in the command, not in the config, because unit tests import `playwright.config.ts` with whatever `.env.local` holds. The passthrough applies the same rule, app address included, before Playwright starts.
- **One integration rule.** `integrationDatabaseHostProblem` loses its override, `setup.ts` applies it, and the four copies go. `INTEGRATION_USE_EXISTING_DATABASE` stays, for CI.
- **Documents.** The deploy-target and override passages go, and `scripts/README.md` states the one local-only rule.

**Out of its reach.** A loopback URL tunneled to a remote database, which no host check can tell apart. And, in a direct run, a server already answering at the suite's address, local or remote. Playwright probes that address before it runs the command, which writes one rate-limit row to that server's database. It then refuses to reuse the server, so no spec runs.

## Verification

- [x] Red first: with the old opt-in set, a remote database is refused by the E2E guard, the preflight, the reset, the passthrough and the integration setup, each before it connects.
- [x] Red first: the server check refuses an unset, malformed or remote `DATABASE_URL` and a remote `NEXT_PUBLIC_APP_URL`, never printing the URL's credentials. The passthrough refuses that address too. `playwright.config.test.ts` pins that the server command runs it first, in CI and locally.
- [x] A direct Playwright run with a remote `DATABASE_URL` stops at that check, before a build, and before the app it would start answers a probe. Run on 2026-12-22 with `--no-deps`, an unresolvable host and the old opt-in set: it exited 1 in two seconds, and the existing build was untouched.
- [ ] Local and CI E2E and integration still pass.
- [ ] The owner runs a read-only check in production for a `users` row with the E2E email, and for `stripe_customers` or `stripe_subscriptions` rows linked to it, and records the result here. It shows only whether such rows exist now, so it rides on the owner's pre-sale production reads and does not block the fix.
- [x] Declined 2026-11-15 by the reviewing session, under the same delegation: a production check for the two fixture rows. Once option 1 ships, no E2E run can target a remote host.

## Related

- BUG-353: the explicit seed flag, and the 2026-11-11 finding that no placeholder is published in production.
- DEBT-532: closed; its database-target "second rule" item moved here.

Corrected 2026-11-15: option 1 replaced the lapsed 2026-10-25 owner decision on a fence, and the integration lane joined the scope.

Corrected 2026-12-22: cited functions instead of line numbers, which had gone stale, and named the guard's own host list and why the four integration copies decide nothing. After a second agent's challenge: the passthrough checks the app address, and the impact on a row with a live Stripe customer is narrower.
