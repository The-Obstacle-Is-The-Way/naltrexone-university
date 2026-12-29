# Integration Tests

Integration tests run against a real PostgreSQL database to verify repository queries, controller actions, and database constraints.

---

Use the exact resolver-provided URL for the full local lane; its host is `127.0.0.1`. Session-proof suites require that URL and reject even a `localhost` substitution. Loopback classification recognizes `[::1]`, but the installed postgres.js URL parser misreads a bracketed IPv6 literal, so setup refuses it with that reason and asks for `127.0.0.1` or `localhost`. A hostname may resolve to IPv6 at the driver level, but that does not bypass the lane’s target restrictions.

## Local Setup

`pnpm test:integration` starts this clone's Postgres and PgBouncer, migrates, seeds placeholders, then runs Vitest. Preparation stops at the first failure and never resets the database. For quick reruns against an already prepared local target, use `INTEGRATION_SKIP_PREPARE=true pnpm test:integration`; this still uses the clone's resolver target. Explicit existing-target mode runs tests only.

The following commands expose each preparation step for diagnosis.

### 1. Start the Test Database

```bash
pnpm db:test:up
```

This resolves the current clone's local test target, then starts Postgres and PgBouncer with that target's project name, `DB_TEST_PORT` and `DB_TEST_POOLER_PORT`. The clone-path mapping normally separates projects and ports; hash/name collisions or explicit overrides can still collide, so check ownership.

PgBouncer runs in transaction mode. It ignores the three timeout startup parameters to reproduce BUG-345's observed Neon behavior; this is not a claim to reproduce Neon's undisclosed configuration in full. `db-pooler-timeouts.integration.test.ts` creates its own disposable database and ordinary role, runs the managed migration entry point through the pooler, and proves server defaults and SQLSTATEs. Only its local fixture pool is recycled. The rest of the integration suite continues to use direct Postgres.

Readiness uses Compose `--wait --wait-timeout 60`; local E2E delegates to the same command and never migrates after a failed readiness check. There is no second Docker inspection/polling layer.

### Interrupted local E2E runs

On the supported macOS/Linux hosts, the orchestrator forwards `SIGINT`/`SIGTERM` to the active command's process groups, including Playwright's separately detached web server, then kills survivors after a two-second grace period. It snapshots descendant ancestry before signalling so a parent exiting early does not strand a server. An interruption is a failed run, never a successful setup. `reuseExistingServer: false` remains mandatory.

If process discovery itself fails, cleanup can still kill the known root group and reports the error; separately detached descendants cannot be discovered on that path. Use the same cwd-verified orphan check below before restarting.

Before another authenticated E2E run, check for running Playwright/`run-local-e2e` processes in every `naltrexone-university*` clone and wait if one is active (the provider user is shared). For a listener left by an uncatchable interruption such as `SIGKILL`, get this clone's app port from `pnpm local:test:target json`. Inspect it with `lsof -nP -iTCP:<resolved-app-port> -sTCP:LISTEN`, then check each candidate with `lsof -a -p <pid> -d cwd`. Terminate only a confirmed orphan whose cwd is this clone; never kill another clone's processes or use a blanket port kill.

### 2. Run Migrations

```bash
TEST_DATABASE_URL="$(pnpm local:test:target database-url)"
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate
```

This applies migration files from `db/migrations/` in order, including extensions like `pgcrypto`. **Do not use `drizzle-kit push`** — it creates tables from the schema but skips migration files, so extensions and constraints defined in migrations will be missing (including the migration's `pgcrypto` extension). On Postgres 16, `gen_random_uuid()` is a core function; it does not depend on that extension ([Postgres documentation](https://www.postgresql.org/docs/16/pgcrypto.html#PGCRYPTO-RANDOM-DATA-FUNCS)).

### 3. Seed Test Data

```bash
TEST_DATABASE_URL="$(pnpm exec tsx scripts/test-lanes/resolve-local-test-target.ts database-url)"
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:seed --include-placeholders
```

Seeds question content and tags from `content/questions/`, plus the ten committed placeholder fixtures. The seed is required for `tag-taxonomy-census.integration.test.ts`, which validates that all tags have canonical kinds; without it, that test file fails with `INTEGRATION_SEED_MISSING`. The flag is required too, as in CI: `content-release-seed-guard.integration.test.ts` expects all ten placeholder rows, and a seed without it never inserts them.

### 4. Run Tests

```bash
pnpm test:integration
```

If the database is unreachable, the test setup fails fast with a clear error message and the exact commands to fix it.

### Live Stripe Provider Contracts (TEST Mode)

The ordinary integration lane remains provider-credential-free: with both `RUN_STRIPE_*` flags off, its twenty live Stripe cases are reported as skipped. Run all twenty with the dedicated command below.

```bash
pnpm test:stripe-provider
```

The runner loads `.env.local` with `override: false`, so an explicitly exported value wins. It accepts only a non-dummy `sk_test_` key and non-dummy `price_` Price, runs the two provider files through `vitest.stripe-provider.config.mts` without database setup, injects both opt-in flags only into the bounded child, and rejects missing prerequisites, skips, partial results, malformed reports, timeouts, and non-passing cases. It preserves the POSIX process-group termination, parent-signal forwarding, and escalation contracts needed to clean up Vitest workers.

The runner requires the eighteenth Checkout contract scenario for DEBT-549 in addition to the previous nineteen provider cases. It exercises the direct cancellation read and both ownership refusals against Stripe TEST.

```text
[stripe-provider] PASS executed=20 passed=20 skipped=0
```

The 2026-12-29 local run produced the twenty-case receipt above (03:17:12Z–03:18:56Z). The 2026-11-29 runs produced `PASS executed=19 passed=19 skipped=0` (00:01:13Z–00:03:07Z, and 04:14:21Z–04:15:58Z once the case ran the invoice step itself), after the seventeenth Checkout contract scenario, a Subscription's card-only invoice payment methods read with its default and its customer's invoice default expanded (BUG-385), raised the requirement to nineteen cases. The 2026-11-28 run produced the eighteen-case receipt (12:57:07Z–12:58:36Z), after the sixteenth Checkout contract scenario, a card-only payment-method configuration that a paid portal configuration names (BUG-385), raised the requirement to eighteen cases. An earlier run that day produced the seventeen-case receipt (12:11:33Z–12:13:03Z), after the fifteenth, a card-only allow-list read back for a paid and a trial Session (BUG-385), raised it from sixteen. The 2026-11-26 run produced the sixteen-case receipt (03:42:13Z–03:43:31Z), after the fourteenth Checkout contract scenario, the checkout adapter's retry that leaves one of two open Sessions (BUG-343 option 9), raised it from fifteen. The 2026-11-25 run produced the fifteen-case receipt (23:51:56Z–23:53:21Z), after the thirteenth scenario, the checkout-refusal adapter's read of blocking Subscriptions (BUG-321), raised it from fourteen. The 2026-10-14 run produced the fourteen-case receipt (04:59:25Z–05:00:44Z), after the twelfth scenario, Session expiry (BUG-343), raised it from thirteen. The 2026-09-25 PaymentMethod and Subscription-default run produced the eleven-case receipt (10:21:44Z–10:23:03Z), after the eighth and ninth Checkout contract scenarios raised the requirement from nine cases. The customer Search runs earlier that day produced the nine-case receipt (07:56:32Z–07:57:33Z, 07:57:51Z–07:59:01Z, and 08:38:19Z–08:39:17Z after the shared-bound review correction), after the seventh scenario raised it from eight. The Subscription-cancel run earlier that day produced the eight-case receipt (00:13:39Z–00:14:19Z), the 2026-09-24 run the seven-case receipt at 16:53:58Z, and the 2026-08-26 activation run the six-case one. Any `PROVIDER_KEY_INVALID` or `PROVIDER_PRICE_INVALID` result is a configuration failure; do not treat it as an expected skip and do not use a live-mode key.

### One-Liner (Full Setup)

```bash
pnpm test:integration
```

### Reset (Nuclear Option)

If the database gets into a bad state:

```bash
pnpm db:test:reset
```

This runs `docker compose -p <resolved-project> down -v` and then starts the resolved `db` and `pgbouncer` services again. `pnpm test:integration` prepares it again afterward.

---

## Port Configuration

| Environment | Port | How Set |
|-------------|------|---------|
| **Local** | Per-clone derived port | `scripts/test-lanes/resolve-local-test-target.ts` exports `DB_TEST_PORT` into `pnpm db:test:*` and local integration/E2E wrappers |
| **CI** | 5432 | `Start test database` Compose step in `.github/workflows/ci.yml` |
| **Transaction pooler, local and CI** | Per-clone derived port | The same resolver exports `DB_TEST_POOLER_PORT`; CI starts `db` and `pgbouncer` together on their Compose network |

The committed `.env.test` file deliberately contains no `DATABASE_URL`. Local wrappers inject the resolver-owned target, and CI opts into its runner-local database with `INTEGRATION_USE_EXISTING_DATABASE=true`. A raw Vitest invocation with no explicit database therefore fails closed instead of guessing a shared local target.

To use a named local target, set `LOCAL_TEST_INSTANCE` before starting Docker. To override ports, set `DB_TEST_PORT` or `DB_TEST_POOLER_PORT` before both startup and testing; use `pnpm local:test:target database-url` when prefixing migration/seed commands. Do not edit committed `.env.test` just for a one-off local port.

---

## CI Pipeline

GitHub Actions (`.github/workflows/ci.yml`) starts its own PostgreSQL 16 container on every run, in its `Start test database` Compose step, from the first of Docker Hub, ECR Public and Google's mirror that serves the pinned digest. It does not depend on local Docker state. The pipeline runs:

1. Pull Postgres and PgBouncer through the bounded registry helper before package installation. After installation, resolve the Compose project and pooler port, then start both services together with `docker compose up -d --wait --wait-timeout 60 --pull never db pgbouncer`. The dependency update guide owns image refresh (BUG-352).
2. `pnpm exec tsx scripts/database/managed/run-managed-db-migrate.ts` — verifies the ledger, applies migrations to the CI database, then verifies it again.
3. `pnpm exec tsx scripts/database/managed/run-managed-db-seed.ts --include-placeholders` — seeds test data, including the placeholder fixtures.
4. `pnpm test:integration:coverage` — runs all integration tests with coverage, including the pooled timeout and managed-migration proofs

Integration tests are part of every PR and every push to `main`.

---

## Test Files

The suites are the `*.integration.test.ts` files in `tests/integration/`; each file's name, with its top-level `describe` or contract runner, says what it covers. Some, such as `tag-taxonomy-census.integration.test.ts`, need the seed data described above. Apart from a suite that checks the seed itself, like the census, a suite creates the rows it asserts on rather than relying on seeded questions.

---

## Troubleshooting

**"Cannot connect to test database"**

The test setup checks database connectivity before running any tests. If you see this error:

1. Is Docker running? Check with `docker ps`
2. Inspect the resolved target with `pnpm local:test:target env`
3. Is the Compose service running for that project? Check with `docker ps --filter label=com.docker.compose.project=<COMPOSE_PROJECT_NAME>`. A bare `docker compose ps` fails without `DB_TEST_POOLER_PORT`, because Compose interpolates the whole file for every command
4. If not, restart: `pnpm db:test:up`
5. If the container exists but tables are missing: re-run migrations (see above)

**Migrations "fail" with no message**

A wrong database port fails without saying why: `drizzle-kit` prints no connection error, and `pnpm db:migrate` reports only `Database command failed (exit code 1).` Its first line, `Database target: LOCAL <host>:<port>/<database>`, names the target it used, so check that. The default integration command stops at that migration failure; an explicitly unprepared quick rerun can instead fail on missing tables. Never hardcode a port: pass the resolved target, as in the setup command above, and check it with `pnpm local:test:target`.

**Stale containers on wrong ports/projects**

If you see an old Compose project, stop it with `COMPOSE_PROJECT_NAME=<old-project> DB_TEST_POOLER_PORT=1 docker compose down` or remove the specific container intentionally. `down` publishes no port, so any value satisfies the file's required variable. Do not remove another clone's active project. Run `pnpm local:test:target env` to confirm the project for this clone, then `pnpm db:test:up`.

**Wrong DATABASE_URL (explicit passthrough only)**

Normal `pnpm test:integration` ignores an inherited `DATABASE_URL` and uses this clone's resolver-owned target, even when `CI` happens to be set. To intentionally use an existing local database, opt in explicitly:

```bash
INTEGRATION_USE_EXISTING_DATABASE=true DATABASE_URL="<local-target>" pnpm test:integration
```

**Refused non-local DATABASE_URL**

`tests/integration/setup.ts` refuses a non-local host before any suite loads, and nothing overrides it (BUG-360). If `DATABASE_URL` points at Neon or any other remote host, use this clone's database through `pnpm test:integration`.

The session-proof suites are stricter. They use `tests/shared/resolve-integration-database-url.ts`, which accepts only this clone's resolver-owned URL, or CI's loopback one.

**`drizzle-kit push` was used instead of `pnpm db:migrate`**

Symptoms: `pgcrypto` extension missing (`db.integration.test.ts` checks the migration's extension), or missing migration-defined constraints. `drizzle-kit push` infers schema from TypeScript but does not run migration SQL files. Fix: reset and re-run migrations.

```bash
pnpm db:test:reset
TEST_DATABASE_URL="$(pnpm local:test:target database-url)"
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:seed --include-placeholders
```

**`tag-taxonomy-census` fails / `INTEGRATION_SEED_MISSING`**

The tags table is empty. Run the default preparation command, or seed the explicitly selected existing target as in Step 3.

**Raw Drizzle Kit configuration reads `.env.local` first**

The connected `db:migrate`, `db:studio`, and `db:seed` package entries refuse an implicit target and require an explicit `DATABASE_URL`; remote human targets also require the exact redacted `DB_TARGET_ACK` reported by the command. A raw dependency-CLI invocation loads `drizzle.config.ts` directly and can still resolve `.env.local`, so do not use it for repository work. Prefix connected package commands with the resolver-selected test `DATABASE_URL` when targeting the local test database. `pnpm db:generate` uses a separate offline configuration and needs no credentials.
