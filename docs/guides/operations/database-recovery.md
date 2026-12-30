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

The [Launch history window](https://neon.com/docs/introduction/plans) was
extended from six hours to seven days on 2026-12-30 (DEBT-534). Older history
does not appear retroactively. Verify the earliest available point in Neon.
Before a bulk production change such as a content bootstrap, seed or data
repair, agree on recovery with the owner. Snapshot storage and extra branches
can cost money. Get approval before creating, replacing or deleting anything.

1. In the Neon Console, opened from Vercel Storage → `naltrexone-db`, open
   **Backup & restore** and create a manual snapshot of `main` named
   `pre-YYYYMMDD-<change>`, expiring in 7 days. Launch allows 100 manual
   snapshots. Confirm the snapshot is ready and record its time. Check
   that a restore can create another root branch (Launch allows five).
2. Make the approved change and verify its result promptly.
3. If recovery is needed, first identify the exact target branch, protect
   recent writes and hold unsafe operations as described below. Prefer
   [multi-step restore](https://neon.com/docs/guides/backup-restore#restore-from-a-snapshot)
   to a separate branch for inspection and selective repair.
4. Replacing `main` moves its compute to the restored branch. The old branch
   becomes `main (old)`. Keep it for reconciliation. The host stays the same
   but if the original was protected, every database role gets a new password.
   Before replacement, agree on the recovery release and credential change
   with the owner. Check the release against the restored schema and its
   [build-time migrations](../release/promote-to-production.md#1-migration-contract-build-command-migration)
   to avoid replaying a harmful migration. Neon currently excludes branches
   created by snapshot restore from instant restore. Verify the next recovery
   path before relying on it.
5. If credentials changed, get owner approval, update `DATABASE_URL` in the
   affected Vercel environment and redeploy the compatible release through
   the normal release checks. [Vercel environment changes](https://vercel.com/docs/environment-variables)
   apply only to new deployments. Confirm the intended domain serves the
   new deployment before checking health.
6. Reconcile as below using `main (old)` as the source. Verify HTTP 200 and
   both `ok` and `db` true at `/api/health` and check affected flows.

## Neon Instant Restore: Recovery-Point Loss and Reconciliation

[Neon Instant Restore](https://neon.com/docs/guides/backup-restore)
replaces the schema and data of every database on the target branch and
interrupts connections. Recent writes survive only on the preserved branch.

Before restoring:

1. Record the target branch, incident start, proposed timestamp/LSN and
   affected write window. Confirm eligibility and available root branch
   slots. Both root and child targets can be eligible. In the Console the
   source must be a root. Restoring a root from another branch can turn the
   target into a child and stop scheduled backups. For `main` prefer its own
   history.
2. Use Neon **Time Travel Assist** to run read-only queries at the proposed
   point and confirm both the data and schema are the intended recovery state.
3. Coordinate a write pause with the owner, including scheduled jobs,
   webhook effects, billing retries and sends. Keep a record of deliveries and
   writes during recovery. Hold unsafe retries until reconciliation is complete.

For a root restored from its own history, Neon preserves the target branch's
final pre-restore state in a separate root backup branch. Console restores automatically use a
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
- Compare `trial_payment_method_setup_operations`, `renewal_consent_records`
  and `renewal_notice_deliveries` against the backup, provider activity and
  actual send outcomes before resuming notices. A restore can rewind past
  [Resend's 24-hour idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys).
  Hold unknown outcomes and follow the [requeue guide](./requeue-renewal-notice.md).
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
