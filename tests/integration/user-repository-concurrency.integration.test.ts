import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as schema from '@/db/schema';
import { DrizzleUserRepository } from '@/src/adapters/repositories/drizzle-user-repository';
import { getPostgresErrorCode } from '@/src/adapters/repositories/postgres-errors';
import { describeRejections } from '@/tests/shared/describe-rejections';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
} from './helpers';

const { db, sql } = createIntegrationDb();
// A second session that watches for lock waits; the client above holds one
// connection.
const lockProbe = createIntegrationDb();
const cleanup = createCleanupState();

// The session or transaction, reporting the SQLSTATE of each transaction or
// savepoint that aborts on it. The repository retries some aborts itself, so
// its callers never see them.
function reportingAbortedTransactions<Session extends object>(
  session: Session,
  aborted: string[],
): Session {
  return new Proxy(session, {
    get(target, property, receiver) {
      const member: unknown = Reflect.get(target, property, receiver);
      if (property !== 'transaction' || typeof member !== 'function') {
        return member;
      }
      return async (...transactionArguments: unknown[]) => {
        try {
          return await Reflect.apply(member, target, transactionArguments);
        } catch (error) {
          aborted.push(getPostgresErrorCode(error) ?? String(error));
          throw error;
        }
      };
    },
  });
}

const STATEMENT_BUILDERS = new Set<PropertyKey>([
  'insert',
  'update',
  'delete',
  'select',
]);

// The session, running `pause` once: after the first statement on it has
// finished, inside whichever transaction ran it, which is still open.
function pausingAfterFirstStatement<Session extends object>(
  session: Session,
  pause: () => Promise<void>,
): Session {
  let paused = false;
  const pauseOnce = async (): Promise<void> => {
    if (paused) return;
    paused = true;
    await pause();
  };
  const watchingStatement = <Builder extends object>(
    builder: Builder,
  ): Builder =>
    new Proxy(builder, {
      get(target, property) {
        const member: unknown = Reflect.get(target, property, target);
        if (typeof member !== 'function') return member;
        if (property === 'then') {
          return (
            onFulfilled?: (value: unknown) => unknown,
            onRejected?: (reason: unknown) => unknown,
          ) =>
            new Promise((resolve, reject) => {
              Reflect.apply(member, target, [resolve, reject]);
            })
              .then(async (rows) => {
                await pauseOnce();
                return rows;
              })
              .then(onFulfilled, onRejected);
        }
        return (...chained: unknown[]) => {
          const next: unknown = Reflect.apply(member, target, chained);
          return typeof next === 'object' && next !== null
            ? watchingStatement(next)
            : next;
        };
      },
    });
  const watchingSession = <Target extends object>(target: Target): Target =>
    new Proxy(target, {
      get(inner, property) {
        const member: unknown = Reflect.get(inner, property, inner);
        if (typeof member !== 'function') return member;
        if (property === 'transaction') {
          return (run: unknown, ...rest: unknown[]) =>
            Reflect.apply(member, inner, [
              (tx: object) =>
                typeof run === 'function'
                  ? Reflect.apply(run, undefined, [watchingSession(tx)])
                  : undefined,
              ...rest,
            ]);
        }
        return (...memberArguments: unknown[]) => {
          const result: unknown = Reflect.apply(member, inner, memberArguments);
          return STATEMENT_BUILDERS.has(property) &&
            typeof result === 'object' &&
            result !== null
            ? watchingStatement(result)
            : result;
        };
      },
    });
  return watchingSession(session);
}

const LOCK_WAIT_TIMEOUT_MS = 3_000;
const LOCK_WAIT_POLL_MS = 25;

// Resolves once `work` has settled, or once the backend `waiterPid`, which
// runs it, waits on a lock that the backend `blockerPid` holds.
async function settledOrBlockedBy(
  work: Promise<unknown>,
  waiterPid: number,
  blockerPid: number,
): Promise<void> {
  let settled = false;
  const markSettled = () => {
    settled = true;
  };
  work.then(markSettled, markSettled);
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  while (!settled && Date.now() < deadline) {
    const [waiting] = await lockProbe.sql<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM pg_stat_activity
      WHERE pid = ${waiterPid}
        AND wait_event_type = 'Lock'
        AND ${blockerPid} = ANY(pg_blocking_pids(pid))
    `;
    if ((waiting?.count ?? 0) > 0) return;
    await sleep(LOCK_WAIT_POLL_MS);
  }
  if (!settled) {
    throw new Error(
      'Timed out waiting for the deletion to finish or to wait on the provisioning transaction',
    );
  }
}

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(lockProbe.sql);
  await closeConnection(sql);
});

describe('DrizzleUserRepository under concurrent sessions', () => {
  // BUG-391: with BUG-320's retry, each loser of that race still aborted a
  // transaction on users_email_uq before it tried again, and a third request
  // could be aborted as a deadlock victim after waiting a second. The first
  // upserts for one new user must settle with no transaction aborted. Half
  // the sessions upsert inside an outer transaction, as the Clerk webhook
  // does, where an abort is a savepoint's.
  it('aborts no transaction when concurrent first-time upserts race for one new user', async () => {
    const sessions = Array.from({ length: 6 }, () => createIntegrationDb());
    const aborted: string[] = [];
    try {
      await Promise.all(sessions.map((session) => session.sql`select 1`));
      for (let round = 0; round < 50; round += 1) {
        const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
        const email = `it-${randomUUID()}@example.com`;

        const results = await Promise.allSettled(
          sessions.map((session, index) =>
            index % 2 === 0
              ? new DrizzleUserRepository(
                  reportingAbortedTransactions(session.db, aborted),
                ).upsertByClerkId(clerkUserId, email)
              : session.db.transaction((tx) =>
                  new DrizzleUserRepository(
                    reportingAbortedTransactions(tx, aborted),
                  ).upsertByClerkId(clerkUserId, email),
                ),
          ),
        );
        const rows = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.clerkUserId, clerkUserId));
        cleanup.userIds.push(...rows.map(({ id }) => id));

        expect(describeRejections(results)).toEqual([]);
        expect(aborted).toEqual([]);
        expect(rows).toHaveLength(1);
      }
    } finally {
      await Promise.all(
        sessions.map((session) => closeConnection(session.sql)),
      );
    }
  });

  // BUG-391: the upsert is more than one statement, and a statement that
  // only finds an existing row does not lock it. A deletion that committed
  // between two of them would have the next one insert the deleted user's
  // row again. Provisioning an existing user must hold the row from its first
  // statement, so a deletion that arrives after it waits and then deletes.
  it('holds an existing user row from its first statement, so a deletion during provisioning leaves no row', async () => {
    const provisioning = createIntegrationDb();
    const deleting = createIntegrationDb();
    try {
      const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
      const email = `it-${randomUUID()}@example.com`;
      const existing = await new DrizzleUserRepository(db).upsertByClerkId(
        clerkUserId,
        email,
      );
      cleanup.userIds.push(existing.id);
      const backendPid = async (session: typeof provisioning) => {
        const [backend] = await session.sql<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
        if (!backend) throw new Error('Expected a backend pid');
        return backend.pid;
      };
      const provisioningPid = await backendPid(provisioning);
      const deletingPid = await backendPid(deleting);

      let deletion: Promise<boolean> | undefined;
      const deleteWhileProvisioning = async () => {
        deletion = new DrizzleUserRepository(deleting.db).deleteByClerkId(
          clerkUserId,
        );
        await settledOrBlockedBy(deletion, deletingPid, provisioningPid);
      };
      await new DrizzleUserRepository(
        pausingAfterFirstStatement(provisioning.db, deleteWhileProvisioning),
      ).upsertByClerkId(clerkUserId, email);
      const deleted = await deletion;

      const rows = await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.clerkUserId, clerkUserId));
      cleanup.userIds.push(...rows.map(({ id }) => id));

      expect(deleted).toBe(true);
      expect(rows).toEqual([]);
    } finally {
      await closeConnection(deleting.sql);
      await closeConnection(provisioning.sql);
    }
  });
});
