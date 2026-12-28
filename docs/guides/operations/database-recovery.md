# Database Rollbacks (Drizzle Migrations)

This project uses Drizzle Kit migrations (`db/migrations/*.sql`). These migrations are **forward-only**.

Before authoring or reviewing a schema change, apply the N-1 and expand/contract
rules in [Migration Authoring → Deployed-Code Compatibility](../database/migrations.md#deployed-code-compatibility).

## Why There Are No “Down” Migrations

- Drizzle Kit generates and applies forward migrations only.
- In production, rollback migrations are risky because they can lose data, hold locks for a long time, or only partially reverse the system state.

## Production Rollback Strategy

Preferred order of operations:

1. **Fix forward** by shipping a new migration.
2. If you must revert the app quickly, roll back application code first, but only to a deployment the [rollback list](../release/promote-to-production.md#keyed-action-output-compatibility) allows.
3. If old code is incompatible with the migrated schema, use provider-level recovery such as PITR or snapshot restore.

Treat schema rollback as incident response work, not a routine deploy step.

## Restore Point Before a Risky Production Data Change

Point-in-time restore reaches back only as far as the project's history window:
6 hours on Neon's Free plan, and 1 day by default on paid plans, which Launch
can raise to 7 days. Check the [owner’s Launch and history-window verification](../../business/README.md#before-the-first-live-sale)
(DEBT-534). A damaging change
found after the window has passed cannot be undone that way. So before any
production change that writes data in bulk, such as the content bootstrap, a
production seed or a data fix, the owner takes a restore point:

1. In the Neon Console, opened from Vercel Storage → `naltrexone-db`, open
   **Backup & restore** and create a manual snapshot of `main` named
   `pre-YYYYMMDD-<change>`, expiring in 7 days. Free allows one manual
   snapshot, so delete an older one first. A snapshot keeps its state until it
   expires, whatever the history window. Before step 2, confirm the snapshot
   is listed there, and record its time beside the change.
2. Make the change, then check its result straight away.
3. If the change went wrong, restore from the snapshot:
   - A **multi-step restore** creates a new branch from the snapshot, to
     inspect and copy rows back from while `main` keeps serving.
   - A **one-step restore** replaces `main` with the snapshot and keeps its
     connection string. Every write since the snapshot moves to the
     `main (old)` backup branch it creates. Reconcile them with the next
     section's steps, reading `main (old)` wherever they name Instant
     Restore's timestamped backup branch, then confirm `/api/health` reports
     the database.

## Neon Instant Restore: Recovery-Point Loss and Reconciliation

**RPO warning:** [Neon Instant Restore](https://neon.com/docs/introduction/branch-restore)
is a complete overwrite, not a merge or refresh. The selected root branch's
schema and data are replaced by the chosen historical state, and every change
after that recovery point is excluded. The operation applies to every database
on the branch and temporarily interrupts connections.

Before restoring:

1. Record the target root branch, incident start, proposed timestamp/LSN, and
   the write window that will be lost. Ordinary child branches do not support
   Instant Restore.
2. Use Neon **Time Travel Assist** to run read-only queries at the proposed
   point and confirm both the data and schema are the intended recovery state.
3. Pause or hold unsafe billing retries and other non-idempotent operator work
   until the post-restore idempotency state is understood.

Neon preserves the target branch's final pre-restore state in a separate root
backup branch. Console restores automatically use a
`{branch_name}_old_{head_timestamp}`-style name; CLI self-history restores
require an explicit `--preserve-under-name <backup_name>`. Keep that branch
available while reconciling post-point writes; it is the source for diffing
state that the overwrite removed. The preserved branch has no compute by
default, so attach a read-only compute (or use another provider-supported
read-only inspection path) before querying it. The restored target keeps its
connection details, but existing connections are interrupted and must recover.

### Disposable restore-drill observations (2026-07-23)

The DEBT-445 owner-run drill validated this runbook against `neonctl 2.23.1` on
a disposable project:

- Record the database server's exact UTC recovery point, but leave a clear
  write-free gap around it. The CLI rejected a fractional-second branch source
  such as `main@2026-07-23T16:08:54.5888Z` as invalid even though the provider
  documentation describes millisecond restore precision; the whole-second
  form `main@2026-07-23T16:08:54Z` succeeded. Confirm the normalized point with
  a read-only point-in-time query before restoring.
- A self-history CLI restore uses
  `neonctl branches restore <target> ^self@<timestamp> --preserve-under-name <backup>`.
  The command returned after 1.12 seconds in the drill, with the restored
  branch briefly reporting `resetting`; the next branch listing reported both
  the restored target and preserved backup `ready` as root branches.
- The restored target contained only the pre-point row, while the explicitly
  named preserved branch contained the pre-point row plus both post-point
  rows. This directly validated overwrite-not-merge behavior and the backup's
  role as the reconciliation source.

After the restore, reconcile by operation rather than assuming provider retry
queues will reconstruct acknowledged work:

- Compare the backup branch with restored `users`, `practice_sessions`,
  `practice_session_question_states`, and `attempts`; restore or replay valid
  post-point user/practice writes deliberately.
- Compare `stripe_customers` and `stripe_subscriptions` with current Stripe
  customer/subscription state. Run and review the Stripe subscription
  reconciler before reopening normal billing operations.
- Audit `stripe_events` and `clerk_events` against retained Stripe and Clerk
  provider event history. Use provider-supported manual resend/replay only
  after determining whether the local effect and ledger row survived.
- Reconcile pending cleanup state, especially
  `pending_stripe_cancellations` and `deleted_clerk_users`, against both the
  provider and the backup branch so lost obligations are re-enqueued once.
- Diff `idempotency_keys` before retrying any application or billing command.
  A rewound key can make an already-completed operation executable again; hold
  unsafe billing retries until the local key, Stripe idempotency result, and
  provider event history agree.

The restore exercise itself remains OWNER-GATED: validate these steps only in a
disposable non-production Neon project on its root branch, and never turn the
exercise into a repository script or run it against Production as part of a
fix wave.

## Local / Test Database

For local integration testing, prefer recreating the database state:

```bash
pnpm db:test:reset
TEST_DATABASE_URL="$(pnpm local:test:target database-url)"
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:seed
```

Notes:

- `pnpm db:test:reset` restarts the resolved Docker Compose Postgres service. It does **not** read `DATABASE_URL`.
- Drizzle commands such as `pnpm db:migrate` and `pnpm db:seed` **do** read `DATABASE_URL`, so prefix them explicitly when targeting the local test database.
- After a reset, rerun both migrations and seed data before running `pnpm test:integration`.
