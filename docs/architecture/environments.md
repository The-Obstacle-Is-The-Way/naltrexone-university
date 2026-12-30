# Deployment Environments: Source of Truth

This document is the repo-backed source of truth for environment scoping and the operator checklist around Clerk, Stripe, Postgres/Neon, and Vercel.

It intentionally avoids hard-coding private dashboard values that the repo cannot self-verify, such as exact account IDs, branch hostnames, webhook secrets, or live price IDs. Those belong in the providers themselves. This document records the contract the codebase expects.

---

## Environment Model

| Environment | URL shape | Branch / deploy source | Auth + billing mode | Database target | Notes |
|-------------|-----------|------------------------|---------------------|-----------------|-------|
| Production | `https://addictionboards.com` | `main` | Clerk live + Stripe live | Isolated production database | Vercel Production deployment |
| Preview | `https://*.vercel.app` on non-`main` branches | Non-`main` branches except `dependabot/**` | Clerk test/dev + Stripe test | Isolated non-production database, shared by every preview; it holds the real question bank | Behind Vercel's login; provider webhooks carry a bypass value ([below](#previews-need-a-vercel-login)) |
| Local app runtime | `http://localhost:3000` or `http://127.0.0.1:3000` | Local checkout | Clerk test/dev + Stripe test | Effective `DATABASE_URL`; an inherited shell value takes precedence over `.env.local` | Should mirror Preview semantics, not Production |
| Local E2E | Resolver-scoped `http://127.0.0.1:<port>` | Local checkout | Clerk test/dev + Stripe test from `.env.local` | Resolver-scoped Docker Postgres via `scripts/test-lanes/resolve-local-test-target.ts` | `pnpm test:e2e` migrates/seeds Docker; an existing target requires an explicit loopback `DATABASE_URL` and the existing-target opt-in; a non-loopback target is always refused |
| Local integration tests | n/a | Local checkout | Clerk skipped (`NEXT_PUBLIC_SKIP_CLERK=true`) | Resolver-scoped Docker Postgres via `scripts/test-lanes/resolve-local-test-target.ts` | Uses `pnpm db:test:*` scripts |

### Core isolation rule

Production, Preview, and local development must never share the same live database or live billing/auth keys.

### Current Vercel/Neon Branch Contract

The current Vercel + Neon setup uses one Neon project with isolated database branches:

- Vercel **Production** targets the Neon `main` branch.
- Vercel **Preview** and **Development** target the Neon `dev` branch.
- The project has been on Neon's [Launch plan](https://neon.com/docs/introduction/plans) since 2026-12-30 (DEBT-534). It has no monthly minimum: the owner pays for what all three environments use, and no monthly allowance can stop the database. The plan is set for the owner's whole Neon installation, so it bills any other database there too.
- These settings live in Neon, not in this repository. Open them from Vercel Storage → `naltrexone-db` → **Open in Neon**:
  - *Compute size.* `main`, `dev` and any new branch each run on 0.25 to 2 compute units (CU). After the upgrade the ceiling stood at 8, which would cost four times as much if something ran away. Raise `main`'s [before a crowd](./capacity.md#before-a-crowd).
  - *Sleep.* A database sleeps after five idle minutes and costs no compute until the next query. Anything that queries it every few minutes keeps it awake.
  - *History.* Seven days, the most Launch allows. The upgrade had left it at 6 hours.
  - *Spending alert.* The Billing page emails the owner at 80% and 100% of a monthly amount. Keep it on **Only send email alerts**: the choice Neon preselects suspends every database at the limit.
- Local `.env.local` should be pulled from or kept equivalent to the Vercel Development environment for local app runtime. Local E2E uses the resolver-scoped Docker database instead, and refuses any remote one.

Redacted Vercel metadata checked on 2026-06-16 confirms a `DATABASE_URL` entry exists in Production, Preview, and Development scopes, with no git-branch-specific override observed. A value-free host comparison on 2026-06-16 (each scope's `DATABASE_URL` pulled to a temp directory outside the repo, compared by host, booleans only — no connection strings or hostnames recorded) confirmed that the **Production** host is distinct from both **Preview** and **Development**, and that **Preview** and **Development** resolve to the **same** non-production host. This matches the contract above: production is isolated from the shared non-production database. The literal Neon branch *names* behind each value are confirmable in the Neon/Vercel dashboards; the safety-critical isolation is verified in-repo here without recording any secret.

Do not hard-code branch hostnames, account ids, passwords, or connection strings in the repo. Verify those values through the Vercel Storage dashboard, Vercel environment variables, or a local redacted host check before running migrations.

### Per-Preview Database Branches

Per-Preview branches are not on yet; DEBT-445 tracks them. Until then every Preview shares the `dev` branch and its migration ledger. Before relying on a Preview whose schema differs from `dev`'s, give each Preview its own branch:

1. Expect a small bill. Launch includes 10 branches, `main` and `dev` among them, and bills each further one by the hour. At least 34 PR branches deployed Previews in each October week, so the cleanup in step 4 decides the cost.
2. In the Neon Console, make `dev` the project's default branch. Vercel's integration creates each Preview's branch, `preview/<git-branch>`, from the default branch, so Previews then copy `dev`'s schema and data, not `main`'s. That keeps production data out only while `dev` holds none, so confirm it does not before turning branching on. Production keeps its own branch, `main`, whichever branch is the default.
3. In Vercel Storage → `naltrexone-db`, in the project connection's settings, select Preview, not Production, under "Create database branch for deployment". Each Preview build then migrates its own branch.
4. In the same change, add a workflow that runs Neon's `delete-branch-action` when a pull request closes, deleting `preview/<head-branch>`, and on a daily schedule deleting any `preview/` branch whose pull request has closed, which catches a renamed head or a failed run. Step-scope the Neon API key as the CI Secret Standard below requires. Without it, a Preview branch is deleted only with its last deployment, after the project's Preview retention period (30 days by default on Hobby and Pro; check it under Settings → Build and Deployment → Deployment Retention Policy), and not while a Vercel retention exception keeps that deployment. Each branch beyond the plan's 10 is billed.
5. Verify: a pushed branch's Preview gets `preview/<branch>` in the Neon Console and migrates it in its build log, and closing the pull request deletes the branch.

### Production Release Gate

Promotion-PR E2E precedes the merge to `main`, except for a promotion that changes only `docs/`, `AGENTS.md` or `CLAUDE.md`; main's own run always includes E2E. Vercel builds the main commit in parallel with main's GitHub Actions `test` job; the required production Deployment Check consumes that exact check before assigning production domains. The Vercel setting, not an echo-only CI `deploy` job, owns this hold. Build Ready alone is not proof of promotion. See [Deployment Procedure](../guides/release/promote-to-production.md#production-deployment-check) for required configuration and the separate CI/domain-assignment receipt.

Production database migrations run during the build, **before** the release gate. They must remain compatible with the live application under the existing [expand/contract authoring contract](../guides/database/migrations.md#deployed-code-compatibility), even if the check fails and the old release keeps serving.

### Vercel Skew Protection, Analytics and Budgets

These live in Vercel, not in this repository. The owner delegated the choices on 2026-12-23 (DEBT-512).

- **Skew Protection is on, with a 12-hour maximum age.** The code already loaded in a browser keeps calling the release it came from until that release is 12 hours old, counted from its creation. A full page load always gets the current release. Vercel extends the age to 60 days for Googlebot and Bingbot.
  - *Proven 2026-12-23 on production:* a request pinned to the previous release was answered by it, and one pinned to a 27-hour-old release was answered by the current one. To repeat it, request `/pricing` with the headers `RSC: 1` and `x-deployment-id: <deployment ID>`, and read `x-nextjs-deployment-id` in the answer.
  - *So a replaced release still runs.* A contracting migration waits for it ([deployed-code compatibility](../guides/database/migrations.md#deployed-code-compatibility)), and a security fix must cut it off ([after a security fix](../guides/release/promote-to-production.md#after-a-security-fix)).
- **Web Analytics is on** for `/`, `/pricing`, `/privacy` and `/terms`. `components/marketing/web-analytics.tsx` holds the list, and the Privacy Policy names the same pages, so change both together. On Pro it costs $0.03 per 1,000 views, from the plan's credit first.
- **Two spend budgets.** `vercel billing budgets list` shows them.
  - *The team's, $20, warns only.* It counts usage beyond the plan's $20 monthly credit, and emails the owner at 50%, 75% and 100% of it.
  - *The project's, $200, pauses production.* It counts all of the project's usage in a billing cycle, the credit included. Usage was running at about $0.40 a day, so only a runaway reaches it.
  - *A pause is an outage.* The site, online cancellation and both crons stop, and Vercel blocks every new deployment. Raising the budget does not resume it: use **Resume Project** on Vercel's Spend Management page, then redeploy whatever was blocked. The limit was set while no customer pays, so review it before the first live sale.

### CI Secret Standard

Owner ruling 2026-09-19, recorded 2026-09-20:

- Keep secrets on their consuming steps, never at workflow/job scope. Required and hosted-checkout Build steps use real compiled public values (or documented credential-free fallbacks) and shape-valid server-only placeholders. Real TEST-mode provider/E2E credentials belong only on E2E; the scheduled provider-contract runner receives only its required Stripe inputs. Codecov gets only its upload token.
- Typecheck, lint, unit, database migrate/seed, integration and browser steps receive no provider credential. Public values are not authentication secrets. Step scoping does not isolate a secret from dependency code executing within the authorized step.
- SHA-pin every action, and pin every container image by digest; `tests/ci-service-images.test.ts` checks the images in every workflow, and that every workflow's Postgres digest matches `docker-compose.yml` (BUG-327, DEBT-516). `tests/ci-workflow.test.ts` verifies action pins in every workflow, and enumerates permitted secret consumers in CI, both Stripe workflows and the operational-alert watcher; `tests/scheduled-run-report-workflows.test.ts` keeps each Stripe workflow's issue-write permission on its report job alone; `scripts/watchers/security-txt-renewal.test.ts` separately verifies the renewal workflow's pins and least-privilege permissions, `scripts/watchers/upstream-fix-watch.test.ts` the upstream-fix watch's permissions, and `scripts/watchers/production-release-watch.test.ts` the production release watch's. Every added workflow needs the corresponding contract. `strictDepBuilds`/`allowBuilds` constrain install scripts, not all later package execution.
- Keep the Dependabot secret store empty and retain its E2E actor guard. Vercel does not build `dependabot/**` branches (`vercel.json`, BUG-327), so Preview secrets never reach unreviewed dependency code either. Do not run bot heads locally with shared credentials. Re-author a reviewed owner PR when PR-time E2E is needed. Revisit only after separate Stripe Sandbox and Clerk-instance isolation at the paying-customer/second-engineer trigger; see [Dependency Update Protocol](../guides/dependencies/updating-dependencies.md#dependabot-prs-and-secrets).
- GitHub Actions has no consumer for `CRON_SECRET`. Its unused copy was deleted on 2026-09-20; API readback found zero matching secrets. This does not attest to Vercel rotation. Startup permits an absent `CRON_SECRET` but rejects an explicitly empty string. Cron authentication checks header safety and the supplied token at request time.

### Deploy Migration Contract

BUG-241 is fixed: the Vercel Build Command (`buildCommand` in `vercel.json`) runs the checked-in Drizzle migrations, between ledger checks, before `pnpm build` ([the exact command](../guides/database/migrations.md)), so they apply to the environment-scoped `DATABASE_URL` before a deployment can serve. This is live on Preview/Development builds immediately and on Production once the change is on `main`. A failed migration fails the build closed, leaving the current deployment serving. Schema migrations are therefore no longer a manual operator step; `pnpm db:seed` (content) remains manual.

---

## Code-Enforced Contract

These rules are enforced by the repo today:

- `lib/env.ts` requires `DATABASE_URL`, Stripe keys, Stripe price IDs, and `NEXT_PUBLIC_APP_URL` in every runtime.
- `NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY` and `NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL` must start with `price_`.
- Clerk keys are required unless `NEXT_PUBLIC_SKIP_CLERK=true`.
- `NEXT_PUBLIC_SKIP_CLERK=true` is allowed for local/CI non-production flows, but it is rejected when `VERCEL_ENV=production`.
- `CLERK_WEBHOOK_SIGNING_SECRET` is required at Vercel production runtime when Clerk is enabled.
- `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is required on Vercel production and preview builds, and must be a base64 AES key of 16, 24 or 32 bytes. Without it, Next.js salts server-action IDs with a key it generates and caches for 14 days, so a deploy after that cache expires (or misses the build cache) leaves a page loaded earlier unable to call its actions (BUG-319). Changing the key changes every action ID once. A page open at the time can fail its next action and needs a full page load. The payment error page reloads automatically only with working session storage and no reload in the preceding 60 seconds. "Try again" retries; a manual full-page reload is the fallback. Next.js also falls back to full navigation when a server response reveals a build-ID mismatch. Production and Preview each have their own key.
- `CONSENT_STATE_SECRET` is required on Vercel production and preview builds, and must be at least 32 characters. The pricing page signs each trial offer with it, and checkout accepts only an offer it signed (DEBT-414 F19b). "Add a card" signs the trial's consent state with it, and the setup webhook checks that signature (DEBT-502 item 6). Off Vercel it stays optional. Without it, `/pricing` fails for a signed-in buyer who is due a trial, and the card form always fails. Changing it makes a pricing page that is already open show its offer again, and a card setup that is already open fail its check, so change it when no setup is pending.
- `STRIPE_WEBHOOK_SECRET_NEXT` is optional and must start with `whsec_`. It is set only while a Stripe major-release migration overlaps two live webhook endpoints, and the route then verifies a delivery against either secret ([Stripe: major-release migration](./integrations/stripe.md#major-release-migration)).
- `CRON_SECRET` may be absent at startup, but an explicitly empty string fails environment validation. Both cron routes validate header safety and authorization at request time and return `401` for a missing or invalid configured value.
- Sentry DSNs are optional. `instrumentation.ts` logs `[SENTRY_DISABLED] ...` on Vercel production when `SENTRY_DSN` is unset; the browser's key no longer stands in for it.
- `playwright.config.ts` loads `.env.local` first, then `.env`, and uses `NEXT_PUBLIC_APP_URL` for `baseURL`.
- `NEXT_PUBLIC_*` values are build-time values. Changing them requires a fresh build.

---

## Intended Operator Scoping

| Variable family | Production | Preview | Development / local |
|-----------------|------------|---------|----------------------|
| `DATABASE_URL` | Production database only | Isolated non-production database | Non-production database only |
| Clerk keys | Live production Clerk instance | Test/development Clerk instance | Test/development Clerk instance |
| Clerk webhook secret | Production Clerk webhook | Preview/dev Clerk webhook if used | Local/dev webhook secret if used |
| Stripe secret + publishable keys | Live mode | Test mode | Test mode |
| Stripe price IDs | Live price IDs | Test price IDs | Test price IDs |
| `NEXT_PUBLIC_APP_URL` | Canonical production domain | The preview's address; on the `dev` preview, its branch alias (`naltrexone-university-git-dev-….vercel.app`) | Local origin you are serving (`127.0.0.1` or `localhost`) |
| `SENTRY_DSN` (server project's key, sensitive, never `NEXT_PUBLIC`) / `NEXT_PUBLIC_SENTRY_DSN` (browser project's key) | Set both: server events and operational alerts need `SENTRY_DSN` | Optional | Optional |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Required; generate with `openssl rand -base64 32` | Required | Optional |
| `CONSENT_STATE_SECRET` | Required; generate with `openssl rand -hex 32` | Required | Optional; the E2E server gets a test-only value |
| `STRIPE_WEBHOOK_SECRET_NEXT` | Only during a major-release migration's overlap; removed when the old endpoint is retired | Unset: the test endpoint moves by a direct swap | Unset |
| `CRON_SECRET` | Required anywhere cron route is exercised | Required if you hit cron route | Required if you hit cron route |
| `GITHUB_READ_TOKEN` (fine-grained, read-only Actions on this repository only, sensitive; DEBT-505) | Required: the renewal job's check of GitHub's scheduled workflows. Without it GitHub is read anonymously, and a refusal at GitHub's per-address limit raises `scheduled_checks_unreadable` | Not needed | Not needed |
| `PREVIEW_LOGIN_CHECK_ORIGIN` (DEBT-542) | Required: the `dev` preview's branch alias (`https://naltrexone-university-git-dev-….vercel.app`, no path), which the renewal job requests signed out each day. Unset, or of another form, it raises `preview_login_unconfirmed` | Not needed | Not needed |

### Stripe account rule

Stripe live mode and test mode should remain on the same Stripe account. This avoids cross-account price/customer drift and matches the historical fix documented in BUG-079.

### Stripe price ID rule

Never change `NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY` or `NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL` while anything still refers to an old ID: a subscription row in the environment's database, former trials' included; a subscription on it in Stripe, recorded or not (`checkout_stripe_holds_unrecorded` is one way a row goes missing); or an open subscription Checkout Session created with it. The app recognizes only the current monthly and annual IDs (DEBT-501 item 2). Every subscription still on an old ID would then fail:

- its webhooks answer 500;
- reads of it throw;
- the reconcile job fails its row;
- the success page sends its buyer to an error;
- a trial learner cannot save a card: a setup already open on Stripe's page ends with the card removed (DEBT-414 F19b). Unless another payment method is already on file, the trial then ends unpaid.

A Session keeps the price it was created with (`line_items`, `src/adapters/gateways/stripe/stripe-checkout-sessions.ts:1622`) and stays completable until Stripe's default expiry, 24 hours after creation, since the create sets no `expires_at`, and the live deployment keeps creating Sessions on the old IDs until the new ones are deployed. So no check made before the deploy settles it. After the deploy, expire every subscription Session still open on an old ID (`checkout.sessions.expire`), then check Stripe again for subscriptions on the old IDs: one completed in between fails as above, and the owner decides its remedy. DEBT-501 item 2 removes that race, for Prices of our product: it takes a subscription's plan from its Stripe Price, not the ID.

A new price for new customers waits for DEBT-501 item 2's recorded-plan design. Nothing enforces this rule yet.

### Clerk key pairing rule

`CLERK_SECRET_KEY` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` must come from the same Clerk instance and the same environment type (`test` vs `live`). Verify that pairing in the Clerk Dashboard; `lib/env.ts` does not establish real instance equality (DEBT-526).

### Clerk JWT key (Production)

`CLERK_JWT_KEY` lets the middleware verify session tokens without fetching Clerk's signing keys from the Backend API (DEBT-503 item 5). Without it, each server instance fetches them every five minutes, and a failed fetch, in a Clerk outage or a network failure, signs every visitor on that instance out. A session token naming an uncached key ID also forces a fetch, so anyone can make a request wait on Clerk. `@clerk/nextjs` does not read this variable itself; `proxy.ts` passes it to `clerkMiddleware` as `jwtKey`.

- **Value.** The production instance's public key in PEM form, from the Clerk Dashboard's API keys page, or built from the key the Frontend API publishes at `/.well-known/jwks.json`. It is public, not a secret. Escaped `\n` newlines are restored.
- **Where.** Vercel Production only. Preview and development use the development instance, and keep fetching.
- **Checked twice.**
  - **On every deploy.** `scripts/deploy/check-clerk-jwt-key.ts`, the first step of `vercel.json`'s `buildCommand`, runs before the migrations. It stops the deploy when the keys Clerk publishes for the publishable key's instance do not include it, so a confirmed mismatch blocks deployment. An unreadable key set follows the unchecked path below.
  - **When Clerk cannot be read.** The deploy goes on, and its log says the key is unchecked. A failed read says nothing about the key, and refusing would let a Clerk outage block every fix. Nothing more is needed unless the key was edited since the last checked deploy. If it was, redeploy once Clerk answers.
  - **At runtime,** more than three rejected signatures in a minute raise `clerk_session_tokens_rejected`.
- **If Clerk changes its signing key,** every visitor is signed out until this is updated. Remove the variable, or set the new key, and redeploy. Do not use Instant Rollback: production has had the key since 2026-10-11, so every production deployment built without it is older than the [rollback list](../guides/release/promote-to-production.md#keyed-action-output-compatibility) allows.

---

## Known Gotchas

### Previews Need a Vercel Login

Vercel Authentication is on, with Standard Protection, since 2026-12-01 (BUG-387). A signed-out request to a deployment or branch address under `*.vercel.app` gets Vercel's login. Checked that day: the `dev` alias answered a GET with 302 and a POST with 401, and the production deployment's own address and its `git-main` alias answered 302. `addictionboards.com` stays public, and `www.addictionboards.com` and `naltrexone-university.vercel.app` redirect to it. Vercel's cron jobs pass the protection: on 2026-12-02 both ran against the production deployment's own address and were answered 200.

**The daily check.** The renewal job requests the `dev` alias's `/api/health` signed out each day, without following the redirect, at the address in Production's `PREVIEW_LOGIN_CHECK_ORIGIN` (DEBT-542, `src/adapters/jobs/preview-login-check.ts`). Only Vercel's login passes, a 302 to `https://vercel.com/sso-api` followed by a query. Any other answer, an unset or malformed address, or a read that fails other than by getting no answer raises `preview_login_unconfirmed` ([Operational alerts](./observability.md#operational-alerts)). A request that gets no answer is only logged. It does not see an opening that starts and ends between two runs, nor another way past the login, such as a Shareable Link or a leaked bypass value, which the rules below cover.

**Why, and never turn it off.** Every preview shares one database, which holds the real question bank, and a preview runs Clerk's development instance and Stripe's test mode, where published test values make a subscribed account. So an open preview gives anyone the bank. BUG-080 turned the protection off to let webhooks through; when a preview webhook fails, fix its address instead.

**Provider webhooks.** Clerk and Stripe cannot log in, so Vercel would answer their preview webhooks with that 401 before the route ran, which was BUG-080. Each preview webhook address therefore ends in the project's Protection Bypass for Automation value, as `?x-vercel-protection-bypass=<value>`: Stripe's test endpoint and Clerk's development endpoint. A new preview webhook needs the same parameter.

**The value opens every protected address, so treat it as a secret.**

- Never print it, and never paste a preview webhook address into a pull request, an issue or a log.
- Stripe's webhook list displays the end of each address, and the preview endpoint's address ends in the value. Never screenshot or copy that page, or Clerk's endpoint page, into a chat, a pull request or an issue.
- Vercel's project record is keyed by the value. Never print that record unfiltered, and never read it or change a value through a tool whose reply you cannot filter, such as the Vercel MCP's `get_project` and `update_project_protection_bypass`. This reads the protection state without it:

  ```bash
  vercel api "/v9/projects/<projectId>?teamId=<orgId>" --raw \
    | jq '{ssoProtection, bypasses: ((.protectionBypass // {}) | length)}'
  ```

  On 2026-12-02 it printed `ssoProtection.deploymentType` as `all_except_custom_domains`, and `bypasses` as 1.

- The value reaches the app in each webhook's URL. The app filters it, by the name term `bypass`, out of the headers and query parameters it sends to Sentry (`lib/sentry-data-collection.ts`).
- Vercel also makes it available to builds and functions as the system variable `VERCEL_AUTOMATION_BYPASS_SECRET`. The app does not read it.

**Reaching a preview.**

- **A browser** must hold a Vercel session for a member of the owner's team. The browser Claude in Chrome drives usually does.
- **A shell** uses `vercel curl <path> --deployment <address>`, which passes the protection itself. Don't add curl's `-v`: it prints the request headers, the value among them. A plain `curl` shows only what a stranger sees.
- **`agent-browser` and Playwright** hold no Vercel session. The owner can sign the `agent-browser` profile in to Vercel once, as for Clerk, or a run can send the value as the `x-vercel-protection-bypass` request header, scoped to the preview's origin. Neither has been run here yet.
- **A session never makes a Shareable Link** to pass the login, by any route: the dashboard's Share button, the aliases API, or the Vercel MCP's `get_access_to_vercel_url` and `patch_url_protection_bypass`. A link opens its address to anyone who holds it, with no login, and one made through the API without a `ttl` "will never expire" ([Vercel's API reference](https://vercel.com/docs/rest-api/aliases/update-the-protection-bypass-for-a-url)). The ways above need none.

**Changing the value.** A project can hold several values, so both work while the webhook addresses move: create a second under Protection Bypass for Automation in the project's Deployment Protection settings, move both webhook addresses to it, confirm a delivery from each, delete the old one, then confirm a delivery from each again. A new value works, and a deleted one stops, on deployments already built.

This puts one webhook address, carrying the newest value, on the clipboard. It prints nothing of the value and passes it to no program as an argument, where the process list would show it:

```bash
(
  # Never enable shell tracing around a secret operation.
  set +x
  trap 'unset value' EXIT
  # The value lives only in this subshell. `printf` is a shell builtin, so the value leaves through a pipe and never an argument list.
  value="$(vercel api "/v9/projects/<projectId>?teamId=<orgId>" --raw \
    | jq -er '[.protectionBypass | to_entries[] | select(.value.scope == "automation-bypass")] | max_by(.value.createdAt) | .key')" &&
    printf '%s' "https://<dev alias><route>?x-vercel-protection-bypass=$value" | pbcopy &&
    echo "The address for <route> is on the clipboard"
)
```

Run it with `<route>` as `/api/stripe/webhook` and paste into the test endpoint in Stripe's Dashboard, then with `/api/webhooks/clerk` and paste into the development endpoint in Clerk's Dashboard ([Clerk](./integrations/clerk.md#webhooks-we-handle)). Clear the clipboard after the last paste with `pbcopy </dev/null`, and note the time.

Then check each address before deleting anything. Send a delivery from each provider:

- **Clerk:** send the endpoint's Testing-tab `user.created` example, or replay an earlier one. The app ignores that type.
- **Stripe:** resend an already-processed event that names no subscription, such as a `checkout.session.expired`, with `stripe events resend <event> --webhook-endpoint <endpoint>`. Its `pending_webhooks` returns to 0 once the preview answers. `stripe webhook_endpoints list | jq -r '.data[].id'` prints the endpoint's ID without its address. Never run that list unfiltered: it prints the address ([Stripe](./integrations/stripe.md#census-commands)).

Read the results in the preview's request log. Keep the filter, which prints only each request's time, status, sender and host:

```bash
vercel logs requests --environment preview --since 30m --query 'requestPath:<route>' --json \
  | jq -r 'select(.data != null) | .data | [.timestamp, .httpStatus, .clientUserAgent, .requestHostname] | @tsv'
```

A 200 on the `dev` alias from `Stripe/1.0` or `Svix-Webhooks`, timed after the paste, shows the address is well formed; go on only when each route shows one. While both values work it does not show which one the endpoint holds: the comparisons below do, and the deliveries are sent again after the deletion. An empty result proves nothing. If a provider reports that its delivery failed, paste that address again and resend.

Then delete the old value. No command reads Clerk's saved address, so it comes through the clipboard: clear the clipboard again, so that only a fresh copy can match, and have the owner reload the endpoint's page in Clerk's Dashboard and copy its whole Endpoint URL, to the clipboard and never into the chat. Then work in one subshell like the one above, with `pbcopy </dev/null` added to its exit trap, so that neither value is printed or passed as an argument:

1. Read both values: the newest with the clipboard recipe's filter, and the old one with `min_by` in place of `max_by`. Stop unless the state read above prints `bypasses` as 2 and the two values differ.
2. Stop unless Stripe's saved address holds the newest. Inside the subshell, capture the value its `url` ends in with `saved="$(stripe webhook_endpoints list | jq -er '.data[] | select(.id == "<endpoint>") | .url | sub("^.*x-vercel-protection-bypass="; "")')"`, and stop unless it equals the newest: `[ "$saved" = "$newest" ]`.
3. Stop unless Clerk's does too. Capture the value the copied address ends in with `saved="$(pbpaste)"; saved="${saved##*x-vercel-protection-bypass=}"`, and stop unless it equals the newest, as in step 2. This step has not been run yet: on 2026-12-02 Clerk's delivery was confirmed only after the deletion.
4. Move the system-variable mark to the newest, with a `PATCH` of `/v1/projects/<projectId>/protection-bypass?teamId=<orgId>` whose body is `{"update":{"secret":"<newest>","isEnvVar":true}}`. Otherwise Vercel refuses the deletion: "One bypass must be the VERCEL_AUTOMATION_BYPASS_SECRET Environment Variable set on deployments".
5. Delete the old one, with the same `PATCH` and the body `{"revoke":{"secret":"<old>","regenerate":false}}`. Note the time.

Build each body with `printf` and send it on stdin (`vercel api … -X PATCH --input -`). Each reply holds the values, so discard it. The state read above then prints `bypasses` as 1; if it prints 2, the deletion did not happen, so start again from the owner's copy.

Then send both deliveries again and read the log again, as before. The same 200, timed after the deletion, shows that endpoint holds the new value.

### Header-Safe `CRON_SECRET` Across Vercel Scopes

`CRON_SECRET` is used as an HTTP `Authorization: Bearer ...` value for both Vercel cron routes. Vercel's [troubleshooting guide](https://vercel.com/kb/guide/troubleshooting-vercel-cron-jobs) tells operators to check for invalid header characters; it does not establish the previously claimed guarantee that every malformed value is rejected during deployment. **Corrected 2026-10-19:** startup permits a missing value and rejects an empty string; header safety and authorization are checked at the request boundary. After parsing the authorization header, both routes reject a configured value containing whitespace, control characters, or characters that cannot be encoded in a Fetch header. They return the same generic `401` as other authorization failures and log only `CRON_SECRET is not header-safe` plus the route. No rate limiter, reconciliation, cleanup, or notice delivery runs on that path. Do not silently repair the value with `.trim()`.

Vercel stores environment variables per scope. Production, Preview, Development, and git-branch-specific Preview overrides can each carry different bytes for the same name. Keep `CRON_SECRET` non-empty, identical, and header-safe in every scope where cron or manual cron calls are expected.

**Prevention**

- Use `printf '%s'` when piping values to `vercel env add`.
- Do not use `echo`, which appends a newline.
- Do not silently trim secrets in application code; reject or reset the bad value at the provider.
- After setting a secret, verify only safe metadata: present, length, trim delta, leading/trailing/internal whitespace booleans, and header-unsafe booleans. Never print the value.
- GitHub Actions does not need `CRON_SECRET`: its former validator checked only the unrelated Actions copy. The owner ruled deletion and rotation on 2026-09-19. `pnpm secret:check-header` (`scripts/deploy/validate-header-safe-secret.ts`) remains a value-free operator tool, using the same `src/adapters/shared/header-secret.ts` validator as both runtime handlers. Vercel Production/Preview/Development still need verification after changes; removing the CI consumer does not prove the provider values were rotated.

**Safe Vercel reset procedure**

Generate the replacement only in process memory. Do not print it or write it to a file, ticket, shell history, log, or chat. Rotate immediately before the reviewed production promotion; an environment-store update alone does not update an already-created deployment. Check each command's status and stop on failure.

```bash
(
  # Never enable shell tracing around a secret operation.
  set +x
  trap 'unset rotation_secret' EXIT
  # One value lives only in this subshell; every later operation is conditional.
  rotation_secret="$(openssl rand -hex 32)" &&
    printf '%s' "$rotation_secret" | vercel env add CRON_SECRET production --force &&
    printf '%s' "$rotation_secret" | vercel env add CRON_SECRET preview --force &&
    printf '%s' "$rotation_secret" | vercel env add CRON_SECRET development --force &&
    vercel env rm CRON_SECRET preview <branch-name> --yes
)
```

Replace `<branch-name>` with a verified override target; if there is no override, omit that final `&&`/removal command. For multiple overrides, keep their removals in the same `&&` chain. The subshell returns the failing operation's nonzero status and clears its in-memory value on exit; a failed scope update cannot proceed to override removal.

After resetting, redeploy the affected Preview and Production targets. Env changes do not repair an already-created deployment.

Verify only value-free metadata after the update (present, length, header-safe). `vercel.json` schedules daily reconciliation for **08:00 UTC** and renewal notices for **09:00 UTC** with [per-minute precision on Pro](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing). Allow up to 60 and 300 seconds respectively after each actual start. Confirm each next scheduled production invocation returns `200` in Vercel logs. A Ready deployment or a manual unauthorized probe cannot supply that receipt. Investigate a missing or failed run promptly. [Vercel does not automatically retry it](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs). Check job results separately.

### A Missed Clerk Webhook Leaves a Stale Email or a Deleted User's Row

Since DEBT-503 item 1, a signed-in page serves the stored `users` row and does not ask Clerk. So a `user.updated` event that never arrives leaves the stored email stale until the user starts a checkout or trial card setup, or until another user's sign-up finds the address held and BUG-284's stale-owner check moves it. A `user.deleted` that never arrives leaves the row and the Stripe customer in place, and the subscription keeps renewing.

- **Delivery.** Clerk sends webhooks through Svix, whose default retry schedule spans about 27 hours. Unless automatic disabling is turned off, an endpoint is disabled after five days in which all attempts fail. That clock starts only after multiple failures within 24 hours, at least 12 hours apart. See [Svix retries](https://docs.svix.com/retries). Deliveries are not guaranteed.
- **Detect.** In the Clerk Dashboard, open Webhooks and the production endpoint, and look for failed messages or a disabled endpoint.
- **Recover.** Fix the cause, re-enable the endpoint if it was disabled, then replay the failed messages from the same page, which can recover every failure since a chosen time. The webhook controller records each event by ID: a replay of an event it already processed is skipped, and one that failed is processed again.
- **Replay promptly.** Until DEBT-511 ships, legal notices go to the stored email, so a missed `user.updated` can misdirect one; after it ships, a send under its last-run rule still can.

### `NEXT_PUBLIC_*` Vars Require Fresh Builds

`NEXT_PUBLIC_*` values are inlined at build time. Updating the environment variable alone is not enough.

If you change `NEXT_PUBLIC_APP_URL`, Clerk publishable keys, Stripe publishable keys, or any other `NEXT_PUBLIC_*` value, trigger a fresh build rather than relying on a cached redeploy.

### Missing Database Migration Causes Silent Write Failures

When code references a newly added column but the target database has not had `pnpm db:migrate` run yet, reads can still work while writes fail with generic `Internal error` responses.

**Typical symptoms**

- Pages load normally.
- Auth works.
- Server actions that write start failing.
- Logs show Postgres errors such as `column "X" does not exist`.

**Diagnosis**

- Inspect Vercel function logs or local server logs.
- Look for the real Postgres error behind the generic controller error handling.
- Compare the repo migration journal to the target DB ledger. Reuse the DEBT-391 primitive: `db/migrations/meta/_journal.json` `entries[].when` must be present in `drizzle.__drizzle_migrations.created_at`.

**Fix (manual fallback — the Vercel Build Command now applies deploy migrations automatically)**

Run migrations against the exact database backing the failing environment. These remote commands refuse to connect until the exact `DB_TARGET_ACK` reported by the target guard is explicitly supplied; follow the [migration target procedure](../guides/database/migrations.md#deployment-contract).

```bash
# Preview / shared non-production DB
DATABASE_URL="<preview-or-dev-connection-string>" DB_TARGET_ACK='<from the refusal>' pnpm db:migrate

# Production DB
DATABASE_URL="<production-connection-string>" DB_TARGET_ACK='<from the refusal>' pnpm db:migrate
```

For local E2E, leave the Development database in `.env.local` alone. E2E refuses remote hosts. `pnpm test:e2e` resolves an isolated Docker Postgres target through `scripts/test-lanes/resolve-local-test-target.ts`, then runs migrations and seed against that Docker URL before Playwright starts.

Do not run migrations by relying on implicit `.env.local` resolution. Every database mutation should pass an explicit `DATABASE_URL` for the intended target.

**Prevention**

The Vercel Build Command applies the checked-in migrations before `pnpm build` for git-triggered Preview and Production builds ([the exact command](../guides/database/migrations.md)), so a deployment cannot serve against a database that is behind the repo migration journal. Keep migrations forward-only and additive where possible; use expand/contract for destructive changes.

Historical example: PR #167 added `claimed_at` to `idempotency_keys`; the code deployed before the non-production database was migrated, which broke write paths until `pnpm db:migrate` was run.

Historical example: SPEC-040 added `attempts.is_omitted` plus two CHECK constraints in migration `0017`, followed by the omitted-attempt backfill in `0018`; answer submission against the Neon `dev` branch failed with "Failed to insert attempt" until that branch was migrated.

### Clerk Development Mode Can Re-Authenticate After Stripe Checkout

In Clerk development mode, non-production sessions may rely on development-mode transport that behaves differently from production cookies. A redirect back from Stripe can therefore land on a sign-in screen in dev/preview even though the equivalent production flow would stay signed in.

Treat this as an environment-mode behavior difference first, not automatically as a production auth bug.

---

## Operator Verification Checklist

When changing environment configuration, verify all of the following:

1. Production uses production/live auth and billing keys only.
2. Preview/local use non-production auth and billing keys only.
3. Production and non-production databases are isolated.
4. `NEXT_PUBLIC_APP_URL` matches the environment actually serving the app.
5. A signed-out request to a preview gets Vercel's login, and each provider's preview webhook address carries the current bypass value ([Previews Need a Vercel Login](#previews-need-a-vercel-login)).
6. Any schema change is applied by the Vercel Build Command migration on deploy; verify the build ran the migration for the target deployment before it serves (the build fails closed otherwise).
7. Publish reviewed content through the [content procedure](./content-pipeline.md#releases-bootstrap-stage-activate-roll-back-and-hold): direct seed only before an active release; stage, preview and activate afterward. Every human command needs the explicit target and any required acknowledgment.
8. Auth and payment flows have been smoke-tested on the target environment after changes.

---

## Related

- [promote-to-production.md](../guides/release/promote-to-production.md)
- [database-recovery.md](../guides/operations/database-recovery.md)
- [Supply-chain policy: licences](../policies/supply-chain.md#licences)
- BUG-079
- BUG-080
- BUG-387
- [proxy.ts](../../proxy.ts)
- [lib/env.ts](../../lib/env.ts)
- [app/api/webhooks/clerk/route.ts](../../app/api/webhooks/clerk/route.ts)
- [app/api/stripe/webhook/route.ts](../../app/api/stripe/webhook/route.ts)
