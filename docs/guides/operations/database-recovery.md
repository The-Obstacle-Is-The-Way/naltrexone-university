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

## Release Checks for Either Restore Method

Before replacing a branch, get owner approval for the restore, its costs
and a release that works with the restored schema. Check its
[build-time migrations](../release/promote-to-production.md#1-migration-contract-build-command-migration)
to avoid replaying a harmful migration. Coordinate a write pause, including
scheduled jobs, webhook effects, billing retries and sends. Record deliveries
and writes during recovery. Hold unsafe retries until reconciliation is complete.

After replacement, verify the backup branch exists and holds the target's
pre-restore state. If it is missing, keep writes paused and alert the owner.
Keep the backup for reconciliation. Verify the serving release against the
restored schema even if credentials stayed the same.

1. If credentials changed, get owner approval and update `DATABASE_URL` in
   the affected Vercel environment.
2. If the serving release is incompatible or the credentials changed, deploy
   the compatible release through the normal release checks.
   [Vercel environment changes](https://vercel.com/docs/environment-variables/managing-environment-variables)
   apply only to new deployments.
3. Confirm the intended domain serves the compatible deployment. Open tabs
   can still call [older releases](../database/migrations.md#deployed-code-compatibility).
   If any can no longer use the schema or credentials, keep affected traffic
   paused until those releases stop serving. With owner approval, use the
   [Skew Protection threshold and verification](../release/promote-to-production.md#after-a-security-fix)
   to retire them sooner.
4. Verify HTTP 200 and both `ok` and `db` true at `/api/health`. Check the
   affected flows and [reconcile recent writes](#reconcile-recent-writes)
   before resuming normal operations.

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
3. If recovery is needed, identify the exact target branch and hold unsafe
   operations. Prefer
   [multi-step restore](https://neon.com/docs/guides/backup-restore#restore-from-a-snapshot)
   to a separate branch for inspection and selective repair.
4. If replacing `main`, follow the [release checks](#release-checks-for-either-restore-method).
   Its compute moves to the restored branch. The host stays the same but if
   the original was protected, every database role gets a new password.
   In the Console, confirm the old branch (`main (old)` by default) and keep
   it for reconciliation. Neon currently excludes branches created by
   snapshot restore from instant restore. Verify the next recovery path
   before relying on it.

## Neon Instant Restore: Recovery-Point Loss and Reconciliation

[Neon Instant Restore](https://neon.com/docs/guides/backup-restore)
replaces the schema and data of every database on the target branch and
interrupts connections. Without a backup the previous state can be lost.

### Before restoring

1. Record the target branch, incident start, proposed timestamp/LSN and
   affected write window. Confirm eligibility and available root branch
   slots. Both root and child targets can be eligible. In the Console the
   source must be a root. Restoring a root from another branch can turn the
   target into a child and stop scheduled backups. For `main` prefer its own
   history.
2. Use Neon **Time Travel Assist** to run read-only queries at the proposed
   point and confirm both the data and schema are the intended recovery state.
3. Plan a backup for every restore, including a child restored from another
   branch. The Console creates one automatically. With the
   [CLI](https://neon.com/docs/cli/branches), set
   `--preserve-under-name <backup_name>`. With the
   [API](https://neon.com/docs/reference/api/branches/restore-project-branch),
   set `preserve_under_name`. Require a backup even when Neon makes it
   optional. Confirm the target and any supplied backup name before restoring.
4. Follow the [release checks](#release-checks-for-either-restore-method).
   Instant Restore keeps the target's connection details. The backup has no
   compute by default. Use read-only access to inspect it and get approval
   before adding compute.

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

### Reconcile recent writes

Provider retries alone cannot reconstruct all acknowledged work.

- Compare `idempotency_keys` before retrying any command. Hold billing retries
  until the local key, Stripe idempotency result and provider history agree.
- Before replaying Checkout or setup events, compare
  `trial_payment_method_setup_operations`, `renewal_consent_records` and
  `renewal_notice_deliveries` with the backup, provider activity and actual
  send outcomes. Checkout replay can send an acknowledgment with a new
  delivery ID. [Resend](https://resend.com/docs/dashboard/emails/idempotency-keys)
  deduplicates only the same key within 24 hours. Hold unknown outcomes
  and follow the [requeue guide](./requeue-renewal-notice.md).
- Compare the [active release and its history](../../architecture/content-pipeline.md#releases-bootstrap-stage-activate-roll-back-and-hold),
  question revisions, withdrawals and holds with the backup. Preserve
  permanent withdrawals and honor current holds. Recover the original
  revision and choice IDs needed by saved answers before replaying them.
- Compare the backup branch with restored `users`, `practice_sessions`,
  `practice_session_question_states`, `attempts`, `bookmarks` and
  `question_feedback`. Reconcile valid changes since the restore point,
  including removals.
- Compare `stripe_customers` and `stripe_subscriptions` with current Stripe
  customer/subscription state. Run and review the Stripe subscription
  reconciler before reopening normal billing operations.
- Audit `stripe_events` and `clerk_events` against retained Stripe and Clerk
  provider event history. Use provider-supported manual resend/replay only
  after determining whether the local effect and ledger row survived.
- Reconcile pending cleanup state, especially
  `pending_stripe_cancellations` and `deleted_clerk_users`, against both the
  provider and the backup branch so lost obligations are re-enqueued once.

The restore exercise itself remains OWNER-GATED: validate these steps only in a
disposable non-production Neon project on its root branch, and never turn the
exercise into a repository script or run it against Production as part of a
fix wave.

## Local / Test Database

Use `pnpm test:integration` to start this clone's database, migrate, seed
the placeholders and run the tests. The [local reset](../testing/integration-tests.md#reset-nuclear-option)
deletes the clone's test volumes. Get approval before a reset, then run
`pnpm test:integration` to prepare the new database.
