# Testing Infrastructure


**Retry policy reverified:** 2026-09-20; the remaining sections were not fully re-audited on this date.

This document covers our E2E testing tools: Playwright and Vercel's agent-browser.

---

## Overview

| Tool | Purpose | When to Use |
| ---- | ------- | ----------- |
| **Playwright** | Scripted E2E tests | Regression testing, CI validation |
| **Agent-Browser** | Agent-driven browser exploration | Exploratory testing; an agent chooses the actions and the CLI runs them |
| **Webapp-Testing Skill** | Python Playwright helpers | Complex automation scenarios |

---

## Playwright

### Configuration

**File:** `playwright.config.ts` (abridged excerpt; the file is authoritative)

```ts
testDir: './tests/e2e',
fullyParallel: false,
retries: 0,
workers: 1,
reporter: [['html', { open: 'never' }], ['list']],
projects: [
  { name: 'setup', retries: process.env.CI ? 2 : 1, teardown: 'cleanup' },
  { name: 'cleanup' },
  {
    name: 'chromium',
    dependencies: ['setup'],
    testIgnore: [/stripe-hosted-.*\.spec\.ts/, /mobile-layout\.spec\.ts/],
  },
  {
    name: 'mobile-smoke',
    use: { ...devices['Pixel 5'], viewport: { width: 375, height: 667 } },
    dependencies: ['setup'],
    grep: /@mobile-smoke/,
    testIgnore: /stripe-hosted-.*\.spec\.ts/,
  },
  {
    name: 'stripe-hosted',
    dependencies: ['setup'],
    testMatch: /stripe-hosted-.*\.spec\.ts/,
  },
],
webServer: {
  command: process.env.CI ? 'pnpm start' : 'pnpm build && pnpm start',
  // process.env plus a test-only CONSENT_STATE_SECRET unless one is set
  env: {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    CONSENT_STATE_SECRET:
      process.env.CONSENT_STATE_SECRET ?? '<test-only value>',
  },
  url: `${baseURL}/api/health`,
  reuseExistingServer: false,
  timeout: 120000,
},
```

- Uses `NEXT_PUBLIC_APP_URL` or defaults to `http://127.0.0.1:3000`
- Runs Chromium only, in two required projects: `chromium` (Desktop Chrome) and `mobile-smoke` (Pixel 5 touch and mobile rendering at 375×667; billing QA separately checks 390×844 by hand)
- `pnpm test:e2e` selects both required projects and excludes every `stripe-hosted-*.spec.ts` file. `mobile-smoke` re-runs only the journeys tagged `@mobile-smoke` (public pages, the pricing CTA, a tutor session, quick practice and subscriber navigation) plus `mobile-layout.spec.ts`, which fails if a public (signed out and signed in) or subscriber page scrolls sideways at 375px or 360px; `chromium` ignores that probe
- The isolated E2E server receives a test-only `CONSENT_STATE_SECRET` unless the environment sets one, so the trial banner's add-card action can sign its Checkout consent state; production and preview carry their own secret
- The `stripe-hosted` project is an observational compatibility probe for Stripe-owned Checkout markup; it is scheduled/manual and never a pull-request or push check
  - Its helpers find every Checkout control through `page.frameLocator()` with no selector, since Stripe renders the form in an iframe, with the card fields possibly in a nested one (BUG-380). `tests/e2e/hosted-checkout-frames.spec.ts` checks this in the required lane against routed pages.
  - A failed scheduled run opens or updates an issue assigned to the owner through the workflow's `report` job (`scripts/watchers/scheduled-run-report.ts`), and the next passing scheduled run closes it; the provider-contract workflow does the same. No hosted run has opened or closed that issue yet; the same path opened #1761 from the upstream-fix watch.
  - GitHub starts the 09:23 UTC schedule hours late, at 22:43 UTC on 2026-11-30, so it can overlap any other E2E run on the shared Clerk user.
  - If a hosted journey fails at **Add a card to keep access**, keep the trace and file a bug: the button twice failed to open its dialog locally (BUG-373).
- The HTML report is configured with `open: 'never'`, so a locally recovered flaky run cannot hold the process open. CI never uploads it: every report carries Clerk development tokens from the setup steps (BUG-328). Both E2E workflows keep tracing local, and upload `test-results/` only after an E2E failure and a passing scan, described under CI below.
- Global setup signs in within a 30-second deadline. If an attempt fails, it signs out the session it created within a 20-second deadline (`tests/e2e/helpers/clerk-session-deadlines.ts`). The deadlines matter because Clerk's sign-in and sign-out run `page.evaluate`, which Playwright never times out. Setup reserves both once its preparation ends, which has a 60-second budget; preflight's two Clerk calls share one 30-second deadline within it. The `setup` and `cleanup` projects also bound page waits and navigations at 15 seconds.
- The stored session's lifecycle (BUG-330):
  - **Testing token.** The setup project runs `clerkSetup()`, and only its sign-in installs the token's route. Signed-in tests restore the stored session without it, as Clerk's guide does; BUG-330 option 4 records why the token stays out of test contexts.
  - **Clerk trace.** Every signed-in test records failed requests, action/RSC and navigation answers, Clerk's Frontend API answers, and Clerk JS's session changes. It prints `[E2E_CLERK_AUTH_TRACE]` on sign-in, a "Failed to fetch" alert or a failed test (BUG-333, BUG-337). Sign-in and alert each report once; a later sign-in is still reported after an alert, and teardown never repeats an earlier report. The 100-entry buffer includes event times and cookie names/lengths. Paths keep only the app's and Clerk's route words: a Clerk ID shows its kind (`sess_…`) and any other segment `…`. Strict allowlists also retain Clerk's own decision names (those `@clerk/backend` defines; any other value shows only its length), numeric `__client_uat`, on requests too, and redirect counts, and the session JWT's numeric `iat`/`exp`; credentials, action IDs, bodies and other query values are omitted. Diagnostic reads share a five-second deadline and note any timeout. It finds Clerk's Frontend API from the publishable key, because `clerkSetup()` sets `CLERK_FAPI` only in the setup worker.
    - **Redirect visibility.** Playwright 1.64.0 can abort a redirected server action before emitting its 307 whenever any route is registered, including the dev-browser echo filter (microsoft/playwright#43242). The two-server contract intentionally requires that event with interception enabled. Playwright 1.64.1 restores this diagnostic path: the isolated contract passed on 2026-10-21, after the release-age gate opened. The upgrade does not fix BUG-337 or explain why Clerk redirected. Signed-in specs must import `test` from `./helpers/clerk-auth-test`; `tests/clerk-auth-fixture-policy.test.ts` enforces that coverage.
    - **Reading a `session-token-but-no-client-uat` redirect (BUG-337).** While a session cookie is present, `tests/e2e/helpers/clerk-client-uat-cookie.ts` keeps the signed-in `__client_uat`. A "0" or a missing cookie beside a live session therefore came from another writer, or from before the session cookie appeared. A nonzero value with that reason is another trigger. `session-token-expired-*` may be the old trigger, its "0" withheld by the keeper. BUG-337 closed with its cause never found: its clean-run count could not tell the keeper from Clerk JS 6.42.0 to 6.48.1. Clerk's server behavior was not checked, and that production skips the writer rests on a read of Clerk JS 6.41.0. It was not reported to Clerk: it was never reproduced, and its four traces date from October 2026.
    - **Cookie evidence.** Chromium can resolve a failed request's headers to the provisional set, which omits Cookie. The `requestfailed` line therefore says cookies are unavailable; it never means no cookies were sent. For a failed redirected fetch, use the redirect response line's `request cookies (response observed)` field as evidence of cookies sent. If that field is unavailable, it proves nothing about cookies. The final context-cookie snapshot describes the jar when reporting, not the failed request.
  - **Failed restore.** If a signed-in test cannot restore the stored session within 20 seconds, it fails with one error naming what Clerk's Frontend API answered (method, path, status, error codes and trace ID; never a token). That error is recorded in `test-results/.auth/`, and every later signed-in test fails with it at once.
  - **Teardown.** Teardown revokes the stored session through Clerk's Backend API by its ID, whatever a browser can see.
- The runner shows the web server's output (`stdout: 'pipe'`), and everything it writes passes the E2E log redaction, because CI logs are public.
- Starts a production server for E2E runs (`pnpm build && pnpm start` locally, `pnpm start` in CI)
- Waits on `/api/health`, not just the root URL, so Playwright startup includes a DB-aware readiness check
- Runs with **1 worker** because authenticated E2E flows share one Clerk user; mutating specs still reset that user to a deterministic baseline in `beforeEach`
- Local `pnpm test:e2e` runs through `scripts/test-lanes/run-local-e2e.ts`, which mirrors CI by preparing a local Docker Postgres first and then invoking Playwright with the Docker `DATABASE_URL`

### Playwright Retry Policy

The default is zero retries, including the required `chromium`, observational
`stripe-hosted`, and `cleanup` projects. A failed product assertion fails that
run; do not override retries to obtain green evidence. The shared session/bookmark
success-path helpers also fail on the first visible product error within an
attempt; explicit error-state tests use the state detector separately. The
[DEBT-475 helper-recovery receipts](https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/blob/68e50ded64935e3212803423c541a26517b6c674/docs/debt/assets/helper-recovery-2026-09-21/verification.md)
record the red-first proof and replacement. Observational means
non-blocking for merge, not permission to hide hosted-test failures.

Only `setup` permits bounded bootstrap recovery: two retries in CI, one locally.
This is an explicit owner-approved exception (2026-09-20), not a provider-outage
classifier: setup runs credential/schema preflight, subscription seeding, state
reset, Clerk setup, and authentication. A recovered setup remains visible as
flaky and must be reported and inspected; a seed/reset/application defect is not
excused by its project name. Exhausted setup attempts fail the run. No global
`failOnFlakyTests` is needed because product projects have no configured retries.
Local tracing uses `retain-on-failure`, so a first-attempt product failure keeps
its diagnostic trace even with zero retries. Successful attempts discard their
traces. CI tracing stays disabled, and both workflows exclude trace archives
from public artifacts because traces can contain authentication material.

Motivating receipt: [promotion CI 35505691274](https://github.com/The-Obstacle-Is-The-Way/naltrexone-university/actions/runs/35505691274)
reported **43 passed / 1 flaky**: 42 product cases and cleanup passed on their
first attempts; credential preflight failed in 856 ms and setup recovered in
5.4 seconds. `CLERK_API_UNAVAILABLE`'s generic fetch-error message does not prove
HTTP 5xx, a 15-second timeout, or a Clerk-wide outage. The owner accepted this
specific setup-only recovery after inspection; no rerun was used. DEBT-471's
hosted-DOM exclusion does not exempt required provider API calls from failure.
The source PR's separate CI 35504721507 passed all 44 cases without retries.
`tests/playwright-lane-policy.test.ts` pins the project retry boundary.

### Playwright Timeout Policy

Timeout usage is policy-controlled. Do not introduce ad-hoc values.

1. **Default first:** Use Playwright defaults unless the flow demonstrably exceeds them.
2. **Prefer assertion-level waits:** Use locator/assertion timeouts for specific async UI points before escalating test-level timeout.
3. **Use `test.setTimeout(...)` only for whole-flow budget increases** when setup + navigation + assertions legitimately require more wall-clock time.
4. **Document every non-default timeout with a rationale comment** directly above the call.

Current approved `test.setTimeout` bands in `tests/e2e/**/*.spec.ts`:

- `120_000`: standard authenticated flows with Clerk + seeded subscription setup.
- `180_000`: multi-page audits or long navigation chains.
- `150_000`: the hosted portal-cancellation journey, whose cases add first-timer resets, a paid-subscription restore, the Stripe-hosted portal and a signed webhook replay; the rationale sits above its call.

Current repo posture:

- `playwright.config.ts` sets `webServer.timeout` (server startup budget).
- No global `timeout` / `expect.timeout` overrides are set in Playwright config.
- `test.slow()` is not currently used in `tests/e2e/**/*.spec.ts`.

### Existing Tests

| File | Purpose |
| ---- | ------- |
| `tests/e2e/global.setup.ts` | Shared setup (Playwright project dependency) |
| `tests/e2e/global-teardown.ts` | Stored-session and per-run customer cleanup |
| `tests/e2e/smoke.spec.ts` | Marketing smoke (home, pricing) |
| `tests/e2e/pricing-unauthenticated.spec.ts` | Pricing behavior for signed-out users |
| `tests/e2e/theme-preference.spec.ts` | Theme preference persistence |
| `tests/e2e/dark-mode.spec.ts` | Dark mode toggle and OS preference |
| `tests/e2e/marketing-contrast.spec.ts` | Marketing contrast regression checks |
| `tests/e2e/subscribe.spec.ts` | Subscription verification (API-seeded) |
| `tests/e2e/checkout-redirect.spec.ts` | Required monthly-trial and paid-annual CTA → Stripe-origin boundary checks; no Stripe DOM interaction |
| `tests/e2e/checkout-success-provider.spec.ts` | Required real-Stripe contract for application-created Session parameters/open rejection plus CLI-triggered completion → real success sync → Postgres persistence → entitlement |
| `tests/e2e/stripe-hosted-trial-start.spec.ts` | Scheduled/manual observational no-card hosted Checkout journey |
| `tests/e2e/stripe-hosted-paid-checkout.spec.ts` | Scheduled/manual observational paid annual hosted Checkout journey |
| `tests/e2e/stripe-hosted-trial-add-card.spec.ts` | Scheduled/manual observational trial add-card journey: opt-in, hosted setup-mode card save, replayed completion, recorded consent and renewing card (DEBT-414 F03b) |
| `tests/e2e/stripe-hosted-portal-cancellation.spec.ts` | Scheduled/manual observational Billing-portal cancellation for paid and trial subscriptions (DEBT-414 F04) |
| `tests/e2e/subscribe-and-practice.spec.ts` | Subscribe + answer a question |
| `tests/e2e/practice.spec.ts` | Practice session answering flow |
| `tests/e2e/session-continuation.spec.ts` | Resume incomplete session |
| `tests/e2e/bookmarks.spec.ts` | Bookmarks CRUD flow |
| `tests/e2e/core-app-pages.spec.ts` | Entitled app pages load |
| `tests/e2e/cross-page-navigation.spec.ts` | Cross-page navigation flows |
| `tests/e2e/session-review-navigation.spec.ts` | Session review with prev/next navigation (SPEC-027/028) |
| `tests/e2e/review-mode-audit.spec.ts` | Review mode read-only audit |
| `tests/e2e/history.spec.ts` | History page flows |
| `tests/e2e/content-change-notices.spec.ts` | Bound-revision update and withdrawal notices |
| `tests/e2e/entitlement-loss.spec.ts` | Expired/revoked entitlement behavior |
| `tests/e2e/legal-pages.spec.ts` | Public legal pages served signed out: status, path, heading and a required clause |
| `tests/e2e/mobile-layout.spec.ts` | Narrow-viewport horizontal overflow |
| `tests/e2e/public-crawl-resources.spec.ts` | Public crawl directives and resources |
| `tests/e2e/public-social-image.spec.ts` | Public social-image response |
| `tests/e2e/security-contact.spec.ts` | Public security contact and security.txt |
| `tests/e2e/trial-add-card.spec.ts` | Required application-owned trial add-card contract |

### Running E2E Tests

```bash
# Run the required E2E project against local Docker Postgres.
# This starts the isolated per-clone Docker test DB, migrates, seeds
# placeholder content, and then runs Playwright against the resolved
# local app/database target.
pnpm test:e2e

# Run the unsupported Stripe-hosted compatibility probes explicitly.
# This is observational and is not part of the pre-push or merge gate.
pnpm test:e2e:stripe-hosted

# Run a specific test file through the same database-isolated local flow.
# Clerk and Stripe test-mode calls remain networked external dependencies.
# pnpm passes the path through as is. With a `--` before it, Playwright gets
# the `--` too, ignores the path and runs the whole suite.
pnpm test:e2e tests/e2e/smoke.spec.ts

# Run with UI (interactive)
pnpm test:e2e --ui

# Debug mode
pnpm test:e2e --debug
```

These commands still execute the setup project by default. If your goal is to run an unauthenticated spec without the authenticated preflight, you must opt out of project dependencies explicitly.

### Environment Variables for E2E

The two required journey projects and the optional hosted project assume authenticated E2E infrastructure because `tests/e2e/global.setup.ts` always runs first. For a normal `pnpm test:e2e` run or an explicit `pnpm test:e2e:stripe-hosted` run, these must be present:

```bash
CLERK_SECRET_KEY=sk_test_...
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
E2E_CLERK_USER_USERNAME=test@example.com
E2E_CLERK_USER_PASSWORD=your-password
STRIPE_SECRET_KEY=sk_test_...
NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY=price_...
NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL=price_...
```

To check which of them `.env.local` sets without printing any value, list the names only:

```bash
rg '^(CLERK_SECRET_KEY|NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY|E2E_CLERK_USER_USERNAME|E2E_CLERK_USER_PASSWORD|STRIPE_SECRET_KEY|NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY|NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL)=' .env.local | cut -d= -f1
```

Locally, these can be provided via `.env.local` (loaded by `playwright.config.ts`). The local `DATABASE_URL` is supplied by `scripts/test-lanes/run-local-e2e.ts`, not `.env.local`: it resolves the current clone's local test target through `scripts/test-lanes/resolve-local-test-target.ts`, starts that target's Docker Compose project, migrates, and seeds with `--include-placeholders` before Playwright starts. The same target also supplies `PORT` and `NEXT_PUBLIC_APP_URL`, but hash collisions or explicit overrides can still select the same port; check ownership before running. CI still supplies its own `DATABASE_URL` through `.github/workflows/ci.yml`, for the database its `Start test database` step runs.

Every database connection the E2E code opens refuses a non-local host unless `ALLOW_NON_LOCAL_DATABASE_URL=true` is set, so a direct `pnpm exec playwright test` that would otherwise use `.env.local`'s remote URL stops in global setup, before it touches the test user's rows. The app server Playwright starts still connects to that URL, and its health probe writes a rate-limit row there first (BUG-360).

Normal local `pnpm test:e2e` runs reuse that per-clone Docker database; they do not tear it down or reset its volume. Only `pnpm db:test:reset` invokes `docker compose down -v`. Checkout Sessions created by the required redirect-boundary tests and by explicit hosted-smoke runs can remain deterministic recovery-chain rungs while Stripe retains their idempotency keys. DEBT-466 and DEBT-470 retain provider-faithful blocking contract coverage for that traversal; do not rotate the user or drop the database volume to mask a traversal failure.

The temporary local `assertLocalTrialCheckoutReplayCapacity()` guard and `[E2E_CHECKOUT_CHAIN_SATURATED]` push exception were removed when DEBT-470 landed the subscription tail jump. The 2026-08-17 characterization had found 11 current-tuple completed Sessions inside 24 hours against the old fallback cap 10. The structural fix now selects a unique exact-metadata tail through a bounded provider list and keeps the old rung walk only as a safe fallback; retained-chain length no longer defines the healthy exact-match path's recovery-create depth. Any failure before the Stripe-origin boundary remains blocking. Failures inside `stripe-hosted-*.spec.ts` are observational provider-compatibility failures, not evidence that a candidate commit is wrong. Stripe's 24-hour statement remains only the earliest pruning eligibility, not an exact deletion deadline.

All three journey projects depend on the `setup` project, which runs the shared credential preflight and seed/reset pass before their tests start. Missing or invalid credentials therefore fail the suite fast instead of silently skipping it. The former fourteen per-spec `test.skip(!hasClerkCredentials, ...)` guards were deleted under DEBT-473; the parser-backed skip-policy scan keeps their floor at zero, so suite setup remains the single fail-closed credential gate.

Do not rely on implicit `.env.local` resolution for deploy-target checks or migrations. Verify the host, then prefix the command with the exact `DATABASE_URL` you intend to use. Never run `db:migrate` against a remote target unless you intentionally mean to mutate that target. Never point a deploy-target check at the production database. Once preflight succeeds, setup upserts the `users` row whose email is `E2E_CLERK_USER_USERNAME`, rebinding its `clerk_user_id` to the test Clerk user, and writes that user's subscription rows; both stay even if the reset then stops. The reset then checks that placeholder-01 and placeholder-02 exist, and stops with `E2E_RESET:PLACEHOLDER_FIXTURES_MISSING` if either is missing; otherwise it republishes both, deletes that user's practice data, then rebuilds it, so a failure between the two leaves it deleted (BUG-360). The target must therefore already hold both fixtures. This path does not seed, and no seed command adds the fixtures to a remote database: `pnpm db:seed --include-placeholders` refuses one (BUG-353). BUG-360's decided fix (2026-11-15) removes deploy-target E2E: E2E and integration will refuse every non-local target.

To intentionally validate a non-production deploy-target database instead of the local Docker database, opt out explicitly and prefix the target URL. This is not the default local flow:

```bash
DEPLOY_TARGET_DATABASE_URL="$(node -e "require('dotenv').config({ path: '.env.local', quiet: true }); const url = process.env.DATABASE_URL; if (!url) throw new Error('Missing DATABASE_URL in .env.local'); process.stdout.write(url)")"
node -e "const u = new URL(process.argv[1]); console.log(u.hostname)" "$DEPLOY_TARGET_DATABASE_URL"
E2E_USE_EXISTING_DATABASE=true ALLOW_NON_LOCAL_DATABASE_URL=true DATABASE_URL="$DEPLOY_TARGET_DATABASE_URL" pnpm test:e2e
```

The E2E credential preflight includes DEBT-391's migration-ledger check: it compares the active database against `db/migrations/meta/_journal.json` before seed/reset. The default local Docker flow also migrates first, so the check should pass by construction; it remains useful for explicit deploy-target runs.

### Test Data Seeding

Required subscription setup is seeded via the Stripe API and direct DB writes in `global.setup.ts` — **no Stripe UI automation participates in merge eligibility**. The separately selected `stripe-hosted` project still drives Checkout markup as an unsupported observational probe.

The setup project currently runs these steps, in this order:

1. `runE2ECredentialHealthCheck()` validates the required env vars and checks:
   - database connectivity
   - `idempotency_keys.completed_at` schema presence
   - Clerk user existence + password validity, returning that user's ID: the run's only Clerk lookup, since concurrent runs share one Clerk instance's rate budget (DEBT-508)
   - Stripe secret-key validity (TEST-mode `sk_test_` shape enforced fail-closed before any Stripe call — global setup mutates provider state, so live-mode keys are rejected at env resolution)
   - Stripe monthly and annual price-ID validity, including plan shape: active, recurring, and billed every 1 month / 1 year (`interval_count` enforced)
2. `sweepE2EStripeCustomers()` deletes per-run CI Stripe customers (`github-ci-<run id>-<attempt>`) more than a day old that no teardown removed, at most 10 per run. It only warns on failure. Global teardown deletes the run attempt's own customer the same way (DEBT-508).
3. `seedTestSubscription({ clerkUserId })` idempotently ensures:
   - the E2E user exists in `users`
   - a Stripe customer exists for the current `E2E_STRIPE_OWNER` and is mirrored in `stripe_customers`
   - an active owner-scoped subscription exists and is mirrored in `stripe_subscriptions`
4. `runE2EUserStateReset()` clears mutable user state and reseeds a deterministic baseline. It finds the seeded user by email in the run's own database, with no Clerk call, so each test's reset spends none of Clerk's budget.

`seedTestSubscription()` ensures:

1. The test user exists in the `users` table (matched by email, with the Clerk user ID preflight verified; called without one, the seed looks it up through `fetchClerkWithRetry`). A mid-run `restoreE2EUserPaidSubscription()` reseeds with the Clerk ID global setup stored this run.
2. A Stripe customer exists for `metadata.e2e_owner === E2E_STRIPE_OWNER` (checked in DB, then Stripe API, created if needed) and is mirrored in `stripe_customers`
3. An active owner-scoped subscription exists (using `pm_card_visa` test payment method) and is mirrored in `stripe_subscriptions`

`global.setup.ts` also seeds a deterministic baseline for the shared authenticated E2E user once per suite run. That suite-level reset is not enough for mutating specs on its own: any spec that writes sessions, attempts, or bookmarks should call `runE2EUserStateReset()` in `beforeEach` so every test starts from the same baseline rather than inheriting artifacts from earlier files or retries.

`checkout-redirect.spec.ts` uses the same reset/reseed lifecycle to prove both required application-owned transitions: an eligible first-timer's monthly trial CTA and a returning user's paid annual CTA each resolve a real Checkout Session and cross onto the `checkout.stripe.com` origin. Required CI performs no selector action or assertion after that boundary. The `stripe-hosted-*.spec.ts` files reuse the lifecycle only in the scheduled/manual compatibility project. Individual test-mode subscription objects are disposable fixture state. The shared Clerk user is not, and neither are the long-lived `local-dev`, `local-clone-*`, `github-ci` and `github-stripe-hosted-smoke` customers; only per-run `github-ci-<run id>-<attempt>` customers are deleted.

`checkout-success-provider.spec.ts` restores a blocking post-boundary contract without scraping Checkout. Stripe's public [Checkout Sessions API](https://docs.stripe.com/api/checkout/sessions) has no operation that completes an arbitrary existing Session. Stripe's supported [`stripe trigger checkout.session.completed`](https://docs.stripe.com/cli/trigger) command does create the necessary real test-mode API objects and side-effect events. The required contract therefore proves two adjacent seams: it retrieves the Session created by the production use case and asserts its parameters plus rejection while `open`, then creates a separate completed Session through the supported trigger and passes that Session through the production `/checkout/success` synchronization, real Drizzle repositories, and entitlement use case. It covers a paid annual subscription and a cardless monthly trial. Do not replace the supported trigger with the CLI fixture's private payment-page endpoint or claim that the CLI can complete the application-created Session.

### Stripe network ownership and failure bounds

The local Docker database makes database state isolated, not the E2E suite hermetic. The selected surfaces below deliberately depend on Stripe test mode and can fail independently of the candidate diff. Direct helper clients use a 15-second request timeout and one SDK network retry; Playwright's setup/default or explicit test timeout is the outer bound.

| Networked surface | Required lane | Scheduled/manual lane | Failure bound |
| ---- | ---- | ---- | ---- |
| `credential-health-check.ts` — Account and configured Price retrieval | setup dependency | setup dependency | 15 seconds/request + one retry; shared 60-second preparation budget before reserved sign-in/sign-out time |
| `seed-test-user.ts` — Customer, PaymentMethod, and Subscription list/retrieve/create/update/cancel/attach | setup dependency | setup dependency | 15 seconds/request + one retry; shared 60-second preparation budget before reserved sign-in/sign-out time |
| `subscription.ts` — Customer, PaymentMethod, and Subscription reset/restore/evidence calls | redirect and provider-contract lifecycle | hosted Checkout journeys | 15 seconds/request + one retry; caller's explicit spec budget (120, 150 or 180 seconds) |
| `paid-checkout.ts` — lifecycle plus Subscription/Invoice/Invoice Payment/PaymentIntent evidence | lifecycle calls; equivalent paid evidence is independently asserted by the provider contract | full evidence in the paid hosted journey | 15 seconds/request + one retry; 120-second spec outer bound |
| `stripe-hosted-checkout.ts` — browser navigation and form submission to `checkout.stripe.com` | none | hosted Checkout journeys | 30-second hosted locator/navigation assertions inside the caller's explicit spec budget |
| Production Checkout Session list/retrieve/create/expire and Subscription list | redirect and provider-contract specs | hosted Checkout journeys | production retry policy inside the caller's explicit spec budget |
| Stripe CLI completed-Session trigger and success-sync Session/Subscription retrieval | annual + cardless-trial provider-contract specs | none | 30-second CLI subprocess; 15 seconds/request + one retry; 120-second spec outer bound |
| `FakeStripeCheckoutClient` fake↔provider contract — Customer and Checkout Session create/retrieve/expire/list, and Subscription list/retrieve | none; normal integration runs skip without the explicit opt-in | weekly/manual `stripe-trial-clock-smoke.yml` provider-contract job via `pnpm test:stripe-provider` | 20-second scheduled test bound plus a five-minute fail-closed process-tree bound inside a ten-minute job |

`workers: 1` remains deliberate. Parallel workers require proof of independent database users, Clerk sessions, Stripe owner/customer namespaces, rate-limit keys, and cleanup; per-worker usernames alone do not establish that contract.

The scheduled Stripe runner requires nineteen named cases: the two trial-clock outcomes plus seventeen `FakeStripeCheckoutClient` scenarios for frozen idempotent replay versus live retrieval, reverse-chronological cursor pagination with `has_more`, terminal-Session visibility, same-key/different-parameter rejection, and a customer's Subscription listing by status and retrieval by id, including the default listing's exclusion of canceled Subscriptions, a single Subscription cancel whose repeat Stripe rejects as a 404 `resource_missing`, Customer Search by whole, case-insensitive metadata value, a PaymentMethod's attach and detach rules, a Subscription default update, a portal configuration's idempotent create and active listing, a Customer's retrieval by id, a Session's expiry, its same-key replay and its refusals, the checkout-refusal adapter's read of a customer's blocking Subscriptions, the checkout adapter's retry that leaves one of two open Sessions, and a card-only allow-list that Stripe reads back as `['card']` for a paid and a trial Session, against a control with no allow-list that offers more, a card-only payment-method configuration that a paid portal configuration names, and a Subscription's card-only invoice payment methods, read with its default and its customer's invoice default expanded. The real half attaches a test card, creates an active Subscription on the TEST Price plus a second one it cancels at once, and cancels any Subscription still active in cleanup. It also creates Search Customers, which cleanup deletes, and polls each Search read until Stripe has indexed them. `pnpm test:stripe-provider` is the one supported manual entry point; it loads `.env.local` without overriding exports, validates the TEST-mode key and Price through the shared provider gate, and injects both `RUN_STRIPE_*` flags only into its bounded child process. The ordinary integration lane stays credential-free and reports all nineteen cases as skipped. The child receives a 20-second scheduled-only test budget because a healthy live trial-clock case was measured at 10.28 seconds, just beyond the ordinary integration lane's global 10-second budget; the existing five-minute process-tree limit remains the outer failure bound. The Search case registers its own 120-second budget. The real half waits for Stripe to index new Customers within one 60-second bound shared by all of the case's reads, so that budget covers the whole wait. The runner rejects a zero-exit skip, a missing/duplicate file or case, any non-passing case, and malformed reporter output. The 2026-08-26 local activation receipt was `PASS executed=6 passed=6 skipped=0`; hosted run `33038731445` supplied the same six-case receipt at verified `main` head `3162a7be91e57eb5c66f0575d675414c91646991` on 2026-08-27. The fifth Checkout scenario (DEBT-472 step 5, 2026-09-24 UTC) raised the requirement to seven cases; its local TEST-mode receipt was `PASS executed=7 passed=7 skipped=0` at 16:53:58Z. The sixth scenario, Subscription cancel (2026-09-25 UTC), raised the requirement to eight cases; its local TEST-mode receipt was `PASS executed=8 passed=8 skipped=0` (00:13:39Z–00:14:19Z). The seventh scenario, customer Search (2026-09-25 UTC), raised the requirement to nine cases; its local TEST-mode receipts were `PASS executed=9 passed=9 skipped=0` (07:56:32Z–07:57:33Z and 07:57:51Z–07:59:01Z, and 08:38:19Z–08:39:17Z after the shared-bound review correction). The PaymentMethod and Subscription-default scenarios (2026-09-25 UTC) raised the requirement to eleven cases; their local TEST-mode receipt was `PASS executed=11 passed=11 skipped=0` (10:21:44Z–10:23:03Z). The expiry scenario (BUG-343, 2026-10-14 UTC) raised the requirement from thirteen to fourteen cases; its local TEST-mode receipt was `PASS executed=14 passed=14 skipped=0` (04:59:25Z–05:00:44Z). The blocking-Subscriptions scenario (BUG-321, 2026-11-25 UTC) raised the requirement to fifteen cases; its local TEST-mode receipt was `PASS executed=15 passed=15 skipped=0` (23:51:56Z–23:53:21Z). The checkout-retry scenario (BUG-343 option 9, 2026-11-26 UTC) raised it to sixteen; its local TEST-mode receipt was `PASS executed=16 passed=16 skipped=0` (03:42:13Z–03:43:31Z). The card-only scenario (BUG-385, 2026-11-28 UTC) raised it to seventeen; its local TEST-mode receipt was `PASS executed=17 passed=17 skipped=0` (12:11:33Z–12:13:03Z). The card-only portal scenario (BUG-385, the same day) raised it to eighteen; its local TEST-mode receipt was `PASS executed=18 passed=18 skipped=0` (12:57:07Z–12:58:36Z). The card-only invoice scenario (BUG-385, 2026-11-29 UTC) raised it to nineteen; its local TEST-mode receipt was `PASS executed=19 passed=19 skipped=0` (00:01:13Z–00:03:07Z, and 04:14:21Z–04:15:58Z once the case ran the step itself).

### Writing New E2E Tests

```typescript
import { expect, test } from '@playwright/test';

test.describe('feature name', () => {
  test('user can do X', async ({ page }) => {
    await page.goto('/path');

    // Use role-based selectors (accessibility-friendly)
    await page.getByRole('button', { name: 'Submit' }).click();

    // Assert on visible content
    await expect(page.getByText('Success')).toBeVisible();
  });
});
```

**Best Practices:**
- Use `getByRole()`, `getByLabel()`, `getByText()` over CSS selectors
- Prefer locator/assertion waits over `waitForLoadState('networkidle')`; use `networkidle` only when it is the correct readiness signal for that page
- Use `expect(locator).toBeVisible()` not `isVisible()`

---

## Agent-Browser (Vercel)

### What Is It?

Vercel's agent-browser is a browser-control CLI that an agent can drive for exploration. The agent chooses actions; the CLI executes them.

**Install:**
```bash
npm install -g agent-browser
```

**Install browser binaries (first time):**
```bash
agent-browser install
```

**Verify:**
```bash
agent-browser --version  # Confirm the CLI is installed and responding
```

### Core Concepts

1. **Snapshots** expose the accessibility tree for inspection; commands can also read HTML.
2. **Refs** such as `@e1` select snapshot elements. [CSS, text, XPath and semantic locators](https://agent-browser.dev/selectors) are also supported.
3. **Screenshots** provide visual evidence; [commands](https://agent-browser.dev/commands) support both screenshots and structured inspection.

### Basic Usage

```bash
# Open a page (starts the browser automatically)
agent-browser open http://localhost:3000

# Snapshot interactive elements (recommended)
agent-browser snapshot -i

# Interact using @refs from the snapshot
agent-browser click @e1
agent-browser fill @e2 "text"
agent-browser wait --load networkidle

# Evidence
agent-browser screenshot /tmp/agent-browser.png --full

# Cleanup
agent-browser close
```

### Authenticated Exploration

Use a persistent `agent-browser` profile, signed in once by a person, as [browser automation](./browser-automation.md) describes. Do not use a saved Playwright `storageState` file with `agent-browser --state`: it fails silently, even for sites without Clerk.

## Webapp-Testing Skill

**Location:** `.agents/skills/webapp-testing/`

Python-based Playwright helpers for complex automation.

### Available Scripts

| Script | Purpose |
| ------ | ------- |
| `scripts/with_server.py` | Manages server lifecycle during tests |

### Example Usage

```bash
# Start server and run automation
python .agents/skills/webapp-testing/scripts/with_server.py \
  --server "pnpm dev" --port 3000 \
  -- python your_script.py
```

### When to Use

- Complex multi-step scenarios
- Screenshot-based debugging
- Console log analysis
- When you need synchronous Python control

---

## CI Integration

### GitHub Actions

CI runs the required E2E layer only on pushes to `main`, manual runs on `main` (DEBT-523) and human same-repo PRs, because it needs repository secrets; Dependabot and fork PRs skip it. Browser installation and the browser-test suite run on every trigger because they need no provider credential. Before unit coverage, required CI runs `pnpm lint:doubles`; local `pnpm lint` invokes the same fail-closed test-double fidelity ratchet, while ordinary Vitest runs no longer pay for it through `globalSetup`. A final `Evidence summary` step reads the actual unit, integration, browser, Build, and E2E `steps.<id>.outcome` values, runs after failures with `if: ${{ !cancelled() }}`, and writes skipped evidence plus a warning instead of letting the aggregate green stand alone (DEBT-473 F5, step 3). Fork PRs run typecheck, lint, unit, integration, browser, and build; the Build step uses real public values when available and shape-valid server-only placeholders. `.github/workflows/stripe-hosted-checkout-smoke.yml` runs only on its daily schedule or explicit dispatch, uses a separate `E2E_STRIPE_OWNER`, and selects only the observational `stripe-hosted` project. Neither workflow uploads the HTML report, because every report carries Clerk development tokens from the setup steps (BUG-328). When their E2E step fails, both run `scripts/ci/scan-playwright-output.ts test-results`, and upload `test-results/` only if the scan passes it. The scan accepts only regular UTF-8 text files (`.md`, `.txt`, `.json`, `.log`) and refuses anything else, such as a zip, a report, an image or a symbolic link, instead of decoding it. It looks for the Clerk credential shapes in `tests/shared/clerk-credential-shapes.ts` after undoing percent-encoding and JSON `\u` escapes; E2E console redaction removes the same shapes from the text as logged. The shapes are a heuristic; the file-type allow-list is what bounds what can be published. The upload leaves out hidden files, which include the stored auth state in `.auth/`, and `**/trace.zip`; Playwright tracing is disabled in CI but uses `retain-on-failure` locally. `tests/ci-workflow.test.ts` requires, in every workflow, that no step names `playwright-report`, that only the scan and scan-gated uploads name `test-results`, and that every upload action passes the scan or is a listed exemption keyed by its artifact name and path. A step that publishes without naming either directory is left to review of workflow changes. The whole required workflow runs on every trigger, and only its E2E step can be skipped by diff. `scripts/ci/e2e-scope.mts` skips it when every file a pull request changes is under `docs/` or is `AGENTS.md` or `CLAUDE.md`. A push to `main` always runs it, because production's Deployment Check waits on that run, so every release has E2E on its exact commit. No source an E2E run executes (the app, its build, the specs, the Playwright config, the local E2E plan and the seed) names those paths, and `app/globals.css` keeps them out of Tailwind's sources; `scripts/ci/e2e-scope.test.ts` checks both. A file moved out of the app counts as the app, and anything the script cannot prove, such as a manual run, runs E2E. The `test` check still reports, so a skip never blocks a merge, and the Evidence summary names the reason. Locally, `AGENTS.md` applies the same rule: a branch whose diff against `dev` changes only those files skips `pnpm test:e2e` and needs no turn on the shared Clerk test user. Path-filtering the whole workflow stays deferred, because a required check that never reports blocks the merge.

E2E runs in CI via Playwright (see `.github/workflows/ci.yml`):

```yaml
# .github/workflows/ci.yml (excerpt)
- name: Run E2E tests
  run: pnpm test:e2e
  env:
    E2E_USE_EXISTING_DATABASE: 'true'
    E2E_CLERK_USER_USERNAME: ${{ secrets.E2E_CLERK_USER_USERNAME }}
    E2E_CLERK_USER_PASSWORD: ${{ secrets.E2E_CLERK_USER_PASSWORD }}
    E2E_STRIPE_OWNER: github-ci-${{ github.run_id }}-${{ github.run_attempt }}
```

### Required Secrets and Values

| Secret | Purpose |
| ------ | ------- |
| `E2E_CLERK_USER_USERNAME` | Test Clerk account username (email) |
| `E2E_CLERK_USER_PASSWORD` | Test Clerk account password |
| `E2E_STRIPE_OWNER` | Stripe test customer/subscription owner namespace. CI sets one per run attempt (`github-ci-<run id>-<attempt>`, DEBT-508), so concurrent runs never share a customer; it is a workflow value, not a secret. Locally, `pnpm test:e2e` sets `local-clone-<instance>`, from the instance that picks the clone's database port, so clones normally get distinct owners; identical instance names or hashes can still collide, and Clerk remains shared. Only a value exported in the shell overrides it; one in `.env.local` is ignored |
| `CLERK_SECRET_KEY` | Clerk API key (preflight uses it to find and verify the E2E user once per run) |
| `STRIPE_SECRET_KEY` | Stripe API key (used to create test subscriptions during seeding) |
| `DATABASE_URL` | CI Postgres connection string for direct DB writes during seeding; local `pnpm test:e2e` supplies the Docker URL automatically |
| `NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY` | Stripe monthly price ID (used during subscription seeding) |
| `NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL` | Stripe annual price ID (validated for the required redirect and provider-backed success contract plus the observational hosted journey) |

---

## Test Coverage Gaps

Playwright coverage intentionally focuses on user-facing regression paths:

- Marketing pages + theme/dark-mode
- Auth + subscription (API-seeded, verified in-app) when E2E Clerk creds are present
- Practice sessions + continuation
- Review + bookmarks

Quick Practice at `/app/practice/quick` is covered by `practice.spec.ts`. Compare each current feature's acceptance criteria with its executable tests before proposing additional E2E coverage.

---

## Troubleshooting

### Playwright won't start server

```bash
# Inspect this clone's resolved local target
pnpm local:test:target env

# Clear Next.js cache
rm -rf .next
```

Do not blanket-kill `:3000`. Local E2E uses a per-clone resolved `PORT`; if that port is already held, identify the holder and stop only the process you own.

### Agent-browser can't connect

Check the browser installation and the selected session/profile. Close only the agent-browser session you own with `agent-browser close`; do not terminate other Chrome sessions.

### Agent-browser says “Browser not launched”

- Run `agent-browser install` (first-time setup)
- Then run `agent-browser close` and retry your `agent-browser open …` command

### Tests flaky on CI

**Do NOT reach for these band-aids:**
- Do not increase timeouts as a first response
- Do not add `waitForLoadState('networkidle')` without understanding why it helps
- Do not add `page.waitForTimeout(1000)` — this masks the root cause

**Instead, diagnose the structural root cause:**

1. **Does the failing test mutate server-side state** (sessions, attempts, bookmarks)?
   - If yes, prefer `runE2EUserStateReset()` in `beforeEach`. See `tests/e2e/helpers/reset-e2e-user-state.ts` for the full reset pattern that clears `idempotency_keys`, `attempts`, `bookmarks`, and `practice_sessions`, then reseeds the deterministic baseline.
2. **Does the failure only occur on retries** (passes on attempt 1, fails on retry)?
   - Suspect cascading state corruption: attempt 1 left database artifacts that retry inherits.
3. **Does the failure occur on CI but not locally?**
   - CI runners have fewer resources. Check if assertions need longer timeouts for legitimate async operations (not arbitrary waits).
4. **Is the test asserting on state created by a different test?**
   - This is a cross-spec dependency. Add explicit state setup in the affected test.

See DEBT-293 for the full analysis and the resolved reset strategy.

### Server actions hang / UI stuck on "Loading..."

**Symptoms:** Playwright screenshots show "Loading..." or skeleton states that never resolve. Server actions return no response. Tests time out with "locator timed out" errors that give no hint about the root cause.

**Most likely causes (in order):**

1. **Database availability:** normal local `pnpm test:e2e` targets Docker Postgres and should not hit Neon cold starts. If you intentionally opted into a deploy-target database with `E2E_USE_EXISTING_DATABASE=true`, a suspended Neon endpoint can add startup latency; no project-specific timing bound is established here. The postgres driver has a 30-second `connect_timeout` and automatic reconnection with exponential backoff, so this usually resolves itself. If tests still fail, verify the selected database is reachable:

   ```bash
   psql "$DATABASE_URL" -c "SELECT 1"
   ```

2. **Local app port conflict:** A previous dev server is still running but in a bad state, or `PORT` was overridden to collide with another process.

   ```bash
   pnpm local:test:target env
   ```

   Stop only the process you own. Do not use blanket `kill -9` on a shared port.

3. **Connection pool exhaustion:** The postgres driver defaults to `max: 10` connections. In dev, the singleton pattern (`globalForDb`) prevents accumulation across HMR reloads. If you suspect exhaustion, restart the dev server.

4. **Network partition / Neon outage:** This applies only to intentional deploy-target runs (`E2E_USE_EXISTING_DATABASE=true`) or app development against Neon. Check [Neon status page](https://neonstatus.com/). The driver's connection-establishment timeout does not bound every query on an established connection. Callers using `withTimeout` (SPEC-029) bound their own UI wait; verify the specific call site rather than assuming every action has that wrapper.

**What the codebase already handles:**
- `connect_timeout: 30s` (postgres driver default) — connections time out
- `max_lifetime: 30-60 min` (random jitter) — connections are recycled
- `keep_alive: 60s` — detects broken TCP connections
- Exponential backoff with jitter on reconnection
- Controller actions using `createAction` receive its error mapping; form wrappers can delegate without it
- Error boundaries on every route

**Client-side timeouts:** practice/review callers using `lib/with-timeout.ts` bound their waits (SPEC-029). This is not a guarantee for every server-action call in the application.

---

## Related Documentation

- [react-component-tests.md](./react-component-tests.md) — React 19 + Vitest component testing setup
- [CLAUDE.md](../../../CLAUDE.md) — Testing mandate and test locations
- SPEC-010 — Controller testing patterns
- [Stripe vendor docs](../../architecture/integrations/stripe.md) — E2E test seeding pattern, test payment methods
- [Clerk vendor docs](../../architecture/integrations/clerk.md) — REST API for user lookup in E2E seeding
- [Playwright Docs](https://playwright.dev/docs/intro)
- [browser-automation.md](./browser-automation.md) — Agent-browser quick reference, auth patterns, common pitfalls
- `.agents/skills/agent-browser/SKILL.md` — Agent-browser CLI full command reference
