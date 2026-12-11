import { randomUUID } from 'node:crypto';
import { sql as drizzleSql, eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as schema from '@/db/schema';
import { ClerkAuthGateway } from '@/src/adapters/gateways/clerk-auth-gateway';
import { DrizzleDeletedClerkUserRepository } from '@/src/adapters/repositories/drizzle-deleted-clerk-user-repository';
import { DrizzleUserRepository } from '@/src/adapters/repositories/drizzle-user-repository';
import { getPostgresErrorCode } from '@/src/adapters/repositories/postgres-errors';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { describeRejections } from '@/tests/shared/describe-rejections';
import {
  answeredRevisionIdOf,
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createQuestion,
} from './helpers';

const { db, sql } = createIntegrationDb();
// A second session for lock-strength probes; the pooled client above holds a
// single connection that the transaction under test reserves.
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

function createScriptedNow(...timestamps: Date[]) {
  if (timestamps.length === 0) {
    return () => {
      throw new Error('Expected at least one scripted timestamp');
    };
  }

  let index = 0;

  return () => {
    if (index >= timestamps.length) {
      throw new Error(
        `Scripted now() exhausted after ${timestamps.length} call(s)`,
      );
    }

    const value = timestamps[index];
    if (value === undefined) {
      throw new Error(
        `Scripted now() exhausted after ${timestamps.length} call(s)`,
      );
    }
    index += 1;
    return value;
  };
}

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(lockProbe.sql);
  await closeConnection(sql);
});

describe('DrizzleUserRepository', () => {
  it.each(['upsertByClerkId', 'updateEmailByClerkId'] as const)(
    'ignores a stale existing-identity write to a foreign-owned email through %s',
    async (operation) => {
      const repo = new DrizzleUserRepository(db);
      const staleObservedAt = new Date('2026-02-01T00:00:00.000Z');
      const currentObservedAt = new Date('2026-02-02T00:00:00.000Z');
      const ownerClerkId = `user_${randomUUID().replaceAll('-', '')}`;
      const incomingClerkId = `user_${randomUUID().replaceAll('-', '')}`;
      const ownedEmail = `it-${randomUUID()}@example.com`;
      const incomingEmail = `it-${randomUUID()}@example.com`;
      const owner = await repo.upsertByClerkId(ownerClerkId, ownedEmail, {
        observedAt: currentObservedAt,
      });
      const incoming = await repo.upsertByClerkId(
        incomingClerkId,
        incomingEmail,
        { observedAt: currentObservedAt },
      );
      cleanup.userIds.push(owner.id, incoming.id);

      await expect(
        repo[operation](incomingClerkId, ownedEmail, {
          observedAt: staleObservedAt,
        }),
      ).resolves.toEqual(incoming);
      await expect(repo.findByClerkId(incomingClerkId)).resolves.toEqual(
        incoming,
      );
    },
  );

  it.each(['upsertByClerkId', 'updateEmailByClerkId'] as const)(
    'stores the newer observation timestamp for a same-email write through %s',
    async (operation) => {
      const repo = new DrizzleUserRepository(db);
      const initialObservedAt = new Date('2026-02-01T00:00:00.000Z');
      const newerObservedAt = new Date('2026-02-02T00:00:00.000Z');
      const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
      const email = `it-${randomUUID()}@example.com`;
      const existing = await repo.upsertByClerkId(clerkUserId, email, {
        observedAt: initialObservedAt,
      });
      cleanup.userIds.push(existing.id);

      await expect(
        repo[operation](clerkUserId, email, {
          observedAt: newerObservedAt,
        }),
      ).resolves.toMatchObject({
        id: existing.id,
        email,
        updatedAt: newerObservedAt,
      });
      await expect(repo.findByClerkId(clerkUserId)).resolves.toMatchObject({
        id: existing.id,
        email,
        updatedAt: newerObservedAt,
      });
    },
  );

  it('throws when scripted time is drawn more times than configured', () => {
    const observedAt = new Date('2026-02-01T00:00:00.000Z');
    const now = createScriptedNow(observedAt);

    expect(now()).toBe(observedAt);
    expect(() => now()).toThrowError(
      'Scripted now() exhausted after 1 call(s)',
    );
  });

  // BUG-320: a new user's first requests can each insert their row at once.
  // Until BUG-391 the loser tripped users_email_uq, not the Clerk ID index the
  // upsert resolves conflicts on, and was retried, though the row it lost to
  // was the same user's. Half the sessions upsert inside an outer
  // transaction, as the Clerk webhook does, so the upsert also runs from a
  // savepoint.
  it('ends concurrent first-time upserts for one new user with one row and no error', async () => {
    const sessions = Array.from({ length: 6 }, () => createIntegrationDb());
    try {
      await Promise.all(sessions.map((session) => session.sql`select 1`));
      for (let round = 0; round < 20; round += 1) {
        const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
        const email = `it-${randomUUID()}@example.com`;

        const results = await Promise.allSettled(
          sessions.map((session, index) =>
            index % 2 === 0
              ? new DrizzleUserRepository(session.db).upsertByClerkId(
                  clerkUserId,
                  email,
                )
              : session.db.transaction((tx) =>
                  new DrizzleUserRepository(tx).upsertByClerkId(
                    clerkUserId,
                    email,
                  ),
                ),
          ),
        );
        const rows = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.clerkUserId, clerkUserId));
        cleanup.userIds.push(...rows.map(({ id }) => id));

        expect(describeRejections(results)).toEqual([]);
        expect(rows).toHaveLength(1);
        expect(
          new Set(
            results.map((result) =>
              result.status === 'fulfilled' ? result.value.id : undefined,
            ),
          ),
        ).toEqual(new Set([rows[0]?.id]));
      }
    } finally {
      await Promise.all(
        sessions.map((session) => closeConnection(session.sql)),
      );
    }
  });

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

  it('upserts users by clerk id and can find them', async () => {
    const repo = new DrizzleUserRepository(db);
    const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
    const email = `it-${randomUUID()}@example.com`;

    const user = await repo.upsertByClerkId(clerkUserId, email);
    cleanup.userIds.push(user.id);

    await expect(repo.findByClerkId(clerkUserId)).resolves.toMatchObject({
      id: user.id,
      email,
    });
  });

  it('locks and returns an existing user inside a transaction', async () => {
    const repo = new DrizzleUserRepository(db);
    const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
    const email = `it-${randomUUID()}@example.com`;

    const user = await repo.upsertByClerkId(clerkUserId, email);
    cleanup.userIds.push(user.id);

    await db.transaction(async (tx) => {
      const txRepo = new DrizzleUserRepository(tx);

      await expect(txRepo.lockByClerkId(clerkUserId)).resolves.toMatchObject({
        id: user.id,
        email,
      });

      // FOR UPDATE takes a RowShareLock on the table for the transaction; a
      // plain select would hold only AccessShareLock.
      const [locks] = await tx.execute(drizzleSql<{ held: number }>`
        select count(*)::int as held
        from pg_locks
        where relation = 'users'::regclass
          and pid = pg_backend_pid()
          and mode = 'RowShareLock'
      `);
      expect(locks).toEqual({ held: 1 });

      // Only FOR UPDATE blocks a concurrent FOR KEY SHARE on the row; the
      // weaker row locks (NO KEY UPDATE, SHARE, KEY SHARE) also take
      // RowShareLock but would let this second session through.
      await expect(
        lockProbe.sql`
          select id from users where id = ${user.id} for key share nowait
        `,
      ).rejects.toMatchObject({ code: '55P03' });
    });
  });

  it('applies observedAt clock-guard semantics when upserting', async () => {
    const repo = new DrizzleUserRepository(db);
    const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;

    const t1 = new Date('2026-02-01T00:00:00.000Z');
    const email1 = `it-${randomUUID()}@example.com`;
    const first = await repo.upsertByClerkId(clerkUserId, email1, {
      observedAt: t1,
    });
    cleanup.userIds.push(first.id);

    const t0 = new Date('2026-01-31T23:00:00.000Z');
    const email2 = `it-${randomUUID()}@example.com`;
    const stale = await repo.upsertByClerkId(clerkUserId, email2, {
      observedAt: t0,
    });
    expect(stale).toMatchObject({
      id: first.id,
      email: email1,
      createdAt: t1,
      updatedAt: t1,
    });

    const t2 = new Date('2026-02-01T01:00:00.000Z');
    const updated = await repo.upsertByClerkId(clerkUserId, email2, {
      observedAt: t2,
    });
    expect(updated).toMatchObject({
      id: first.id,
      email: email2,
      createdAt: t1,
      updatedAt: t2,
    });

    const t3 = new Date('2026-02-01T02:00:00.000Z');
    const bumped = await repo.upsertByClerkId(clerkUserId, email2, {
      observedAt: t3,
    });
    expect(bumped).toMatchObject({
      id: first.id,
      email: email2,
      createdAt: t1,
      updatedAt: t3,
    });
  });

  it('updates email when upserting an existing user', async () => {
    const firstObservedAt = new Date('2026-02-01T00:00:00.000Z');
    const secondObservedAt = new Date('2026-02-01T00:00:01.000Z');
    const repo = new DrizzleUserRepository(
      db,
      createScriptedNow(firstObservedAt, secondObservedAt),
    );
    const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;

    const first = await repo.upsertByClerkId(
      clerkUserId,
      `it-${randomUUID()}@example.com`,
    );
    cleanup.userIds.push(first.id);

    const secondEmail = `it-${randomUUID()}@example.com`;
    const second = await repo.upsertByClerkId(clerkUserId, secondEmail);

    expect(second).toMatchObject({
      id: first.id,
      email: secondEmail,
      createdAt: firstObservedAt,
      updatedAt: secondObservedAt,
    });
  });

  it('rejects a different Clerk identity for an existing email without reassigning the row', async () => {
    const firstObservedAt = new Date('2026-02-01T00:00:00.000Z');
    const secondObservedAt = new Date('2026-02-01T00:00:01.000Z');
    const repo = new DrizzleUserRepository(
      db,
      createScriptedNow(firstObservedAt, secondObservedAt),
    );
    const email = `it-${randomUUID()}@example.com`;
    const clerkId1 = `user_${randomUUID().replaceAll('-', '')}`;
    const clerkId2 = `user_${randomUUID().replaceAll('-', '')}`;

    const first = await repo.upsertByClerkId(clerkId1, email);
    cleanup.userIds.push(first.id);

    await expect(repo.upsertByClerkId(clerkId2, email)).rejects.toMatchObject({
      code: 'CONFLICT',
      existingClerkUserId: clerkId1,
      details: {
        reason: 'user_email_owned_by_another_identity',
      },
    });

    await expect(repo.findByClerkId(clerkId1)).resolves.toMatchObject({
      id: first.id,
      email,
      createdAt: firstObservedAt,
    });
    await expect(repo.findByClerkId(clerkId2)).resolves.toBeNull();
  });

  it('rejects stale cross-identity observations instead of returning the existing identity', async () => {
    const repo = new DrizzleUserRepository(db);
    const email = `it-${randomUUID()}@example.com`;
    const clerkId1 = `user_${randomUUID().replaceAll('-', '')}`;
    const clerkId2 = `user_${randomUUID().replaceAll('-', '')}`;
    const t2 = new Date('2026-02-01T02:00:00.000Z');
    const t1 = new Date('2026-02-01T01:00:00.000Z');

    const first = await repo.upsertByClerkId(clerkId1, email, {
      observedAt: t2,
    });
    cleanup.userIds.push(first.id);

    await expect(
      repo.upsertByClerkId(clerkId2, email, {
        observedAt: t1,
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      existingClerkUserId: clerkId1,
    });

    await expect(repo.findByClerkId(clerkId1)).resolves.toMatchObject({
      id: first.id,
      email,
    });
    await expect(repo.findByClerkId(clerkId2)).resolves.toBeNull();
  });

  it('reports the current owner when email synchronization collides with another identity', async () => {
    const repo = new DrizzleUserRepository(db);
    const ownedEmail = `it-${randomUUID()}@example.com`;
    const otherEmail = `it-${randomUUID()}@example.com`;
    const ownerClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const incomingClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const owner = await repo.upsertByClerkId(ownerClerkId, ownedEmail);
    const incoming = await repo.upsertByClerkId(incomingClerkId, otherEmail);
    cleanup.userIds.push(owner.id, incoming.id);

    await expect(
      repo.updateEmailByClerkId(incomingClerkId, ownedEmail, {
        observedAt: new Date(incoming.updatedAt.getTime() - 1),
      }),
    ).resolves.toEqual(incoming);

    await expect(
      repo.updateEmailByClerkId(incomingClerkId, ownedEmail, {
        observedAt: new Date(
          Math.max(owner.updatedAt.getTime(), incoming.updatedAt.getTime()) + 1,
        ),
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      existingClerkUserId: ownerClerkId,
      details: {
        reason: 'user_email_owned_by_another_identity',
      },
    });
    await expect(repo.findByClerkId(ownerClerkId)).resolves.toMatchObject({
      id: owner.id,
      email: ownedEmail,
    });
    await expect(repo.findByClerkId(incomingClerkId)).resolves.toMatchObject({
      id: incoming.id,
      email: otherEmail,
    });
  });

  it('keeps an outer transaction usable after email synchronization collides with another identity', async () => {
    const repo = new DrizzleUserRepository(db);
    const ownedEmail = `it-${randomUUID()}@example.com`;
    const otherEmail = `it-${randomUUID()}@example.com`;
    const ownerClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const incomingClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const owner = await repo.upsertByClerkId(ownerClerkId, ownedEmail);
    const incoming = await repo.upsertByClerkId(incomingClerkId, otherEmail);
    cleanup.userIds.push(owner.id, incoming.id);
    const observedAt = new Date(
      Math.max(owner.updatedAt.getTime(), incoming.updatedAt.getTime()) + 1,
    );

    await db.transaction(async (tx) => {
      const txRepo = new DrizzleUserRepository(tx);
      let caught: unknown;

      try {
        await txRepo.updateEmailByClerkId(incomingClerkId, ownedEmail, {
          observedAt,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toMatchObject({
        code: 'CONFLICT',
        existingClerkUserId: ownerClerkId,
        details: {
          reason: 'user_email_owned_by_another_identity',
        },
      });
      await expect(txRepo.findByClerkId(ownerClerkId)).resolves.toMatchObject({
        id: owner.id,
        email: ownedEmail,
      });
      await expect(
        txRepo.findByClerkId(incomingClerkId),
      ).resolves.toMatchObject({
        id: incoming.id,
        email: otherEmail,
      });
    });
  });

  it('keeps an outer transaction usable after classifying an email conflict', async () => {
    // Every write reads the same instant, as two writes in one millisecond
    // would, so the conflict cannot depend on the clock moving (BUG-342).
    const instant = new Date();
    const clock = () => instant;
    const repo = new DrizzleUserRepository(db, clock);
    const email = `it-${randomUUID()}@example.com`;
    const existingClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const incomingClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const existing = await repo.upsertByClerkId(existingClerkId, email);
    const incoming = await repo.upsertByClerkId(
      incomingClerkId,
      `it-${randomUUID()}@example.com`,
    );
    cleanup.userIds.push(existing.id);
    cleanup.userIds.push(incoming.id);
    expect(existing.updatedAt).toEqual(instant);
    expect(incoming.updatedAt).toEqual(instant);

    await db.transaction(async (tx) => {
      const txRepo = new DrizzleUserRepository(tx, clock);
      let caught: unknown;

      try {
        // Only a strictly later write replaces the stored email.
        await txRepo.upsertByClerkId(incomingClerkId, email, {
          observedAt: new Date(incoming.updatedAt.getTime() + 1),
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toMatchObject({
        code: 'CONFLICT',
        existingClerkUserId: existingClerkId,
        details: {
          reason: 'user_email_owned_by_another_identity',
        },
      });
      await expect(
        txRepo.findByClerkId(existingClerkId),
      ).resolves.toMatchObject({
        id: existing.id,
        email,
      });
      await expect(
        txRepo.findByClerkId(incomingClerkId),
      ).resolves.toMatchObject({
        id: incoming.id,
        email: incoming.email,
      });
    });
  });

  it('synchronizes a moved owner before creating a distinct incoming identity on the raw-db path', async () => {
    const repo = new DrizzleUserRepository(db);
    const logger = new FakeLogger();
    const reusedEmail = `it-${randomUUID()}@example.com`;
    const movedEmail = `it-${randomUUID()}@example.com`;
    const existingClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const incomingClerkId = `user_${randomUUID().replaceAll('-', '')}`;
    const t1 = new Date('2026-02-01T00:00:00.000Z');
    const t2 = new Date('2026-02-01T01:00:00.000Z');
    const t3 = new Date('2026-02-01T02:00:00.000Z');
    const existing = await repo.upsertByClerkId(existingClerkId, reusedEmail, {
      observedAt: t1,
    });
    cleanup.userIds.push(existing.id);
    const question = await createQuestion(db, cleanup, {
      slug: `bug-284-${randomUUID()}`,
      status: 'published',
      difficulty: 'medium',
    });
    await db.insert(schema.stripeCustomers).values({
      userId: existing.id,
      stripeCustomerId: `cus_${randomUUID().replaceAll('-', '')}`,
    });
    await db.insert(schema.stripeSubscriptions).values({
      userId: existing.id,
      stripeSubscriptionId: `sub_${randomUUID().replaceAll('-', '')}`,
      status: 'active',
      priceId: 'price_bug_284',
      currentPeriodEnd: new Date('2026-03-01T00:00:00.000Z'),
    });
    await db.insert(schema.bookmarks).values({
      userId: existing.id,
      questionId: question.id,
    });
    await db.insert(schema.attempts).values({
      userId: existing.id,
      questionId: question.id,
      questionRevisionId: await answeredRevisionIdOf(
        db,
        question.id,
        question.correctChoiceId,
      ),
      selectedChoiceId: question.correctChoiceId,
      isCorrect: true,
    });
    // DEBT-503 item 1: the session names the incoming Clerk user, which has
    // no row yet, so the gateway provisions it through BUG-284's rules.
    const deps = {
      userRepository: repo,
      deletedClerkUsers: new DrizzleDeletedClerkUserRepository(db),
      logger,
      getSessionClerkUserId: async () => incomingClerkId,
      getClerkUserById: async (clerkUserId: string) =>
        clerkUserId === incomingClerkId
          ? {
              id: incomingClerkId,
              updatedAt: t3.getTime(),
              emailAddresses: [{ emailAddress: reusedEmail }],
            }
          : clerkUserId === existingClerkId
            ? {
                id: existingClerkId,
                updatedAt: t2.getTime(),
                emailAddresses: [{ emailAddress: movedEmail }],
              }
            : null,
    };
    const gateway = new ClerkAuthGateway(deps);

    const incoming = await gateway.requireUser();
    cleanup.userIds.push(incoming.id);

    expect(incoming.id).not.toBe(existing.id);
    await expect(repo.findByClerkId(existingClerkId)).resolves.toMatchObject({
      id: existing.id,
      email: movedEmail,
    });
    await expect(repo.findByClerkId(incomingClerkId)).resolves.toMatchObject({
      id: incoming.id,
      email: reusedEmail,
    });
    await expect(
      db.query.stripeCustomers.findFirst({
        where: eq(schema.stripeCustomers.userId, existing.id),
      }),
    ).resolves.toMatchObject({ userId: existing.id });
    await expect(
      db.query.stripeSubscriptions.findFirst({
        where: eq(schema.stripeSubscriptions.userId, existing.id),
      }),
    ).resolves.toMatchObject({ userId: existing.id });
    await expect(
      db.query.bookmarks.findFirst({
        where: eq(schema.bookmarks.userId, existing.id),
      }),
    ).resolves.toMatchObject({ userId: existing.id });
    await expect(
      db.query.attempts.findFirst({
        where: eq(schema.attempts.userId, existing.id),
      }),
    ).resolves.toMatchObject({ userId: existing.id });
    expect(logger.infoCalls).toEqual([
      {
        context: {
          existingClerkUserId: existingClerkId,
          incomingClerkUserId: incomingClerkId,
          resolution: 'existing_identity_email_synchronized',
        },
        msg: 'Resolved Clerk user email ownership conflict',
      },
    ]);
  });

  it('deletes by clerk id and returns false when missing', async () => {
    const repo = new DrizzleUserRepository(db);
    await expect(repo.deleteByClerkId('user_missing')).resolves.toBe(false);

    const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
    const user = await repo.upsertByClerkId(
      clerkUserId,
      `it-${randomUUID()}@example.com`,
    );
    cleanup.userIds.push(user.id);

    await expect(repo.deleteByClerkId(clerkUserId)).resolves.toBe(true);
    await expect(repo.findByClerkId(clerkUserId)).resolves.toBeNull();
  });

  it('finds a user by local id', async () => {
    const repo = new DrizzleUserRepository(db);
    const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
    const email = `it-${randomUUID()}@example.com`;
    const user = await repo.upsertByClerkId(clerkUserId, email);
    cleanup.userIds.push(user.id);

    await expect(repo.findById(user.id)).resolves.toEqual({
      id: user.id,
      email,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    });
  });

  it('returns null from findById for an absent local id', async () => {
    const repo = new DrizzleUserRepository(db);

    await expect(repo.findById(randomUUID())).resolves.toBeNull();
  });

  it('returns null from lockByClerkId when the user does not exist', async () => {
    await db.transaction(async (tx) => {
      const txRepo = new DrizzleUserRepository(tx);
      await expect(
        txRepo.lockByClerkId(`user_${randomUUID().replaceAll('-', '')}`),
      ).resolves.toBeNull();
    });
  });

  it('holds the transaction-scoped subscription write lock on the user id until commit', async () => {
    const repo = new DrizzleUserRepository(db);
    const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
    const user = await repo.upsertByClerkId(
      clerkUserId,
      `it-${randomUUID()}@example.com`,
    );
    cleanup.userIds.push(user.id);
    // pg_advisory_xact_lock(bigint) exposes its key as classid (high 32 bits)
    // and objid (low 32 bits) with objsubid 1; hashtext(user id) is that key.
    const heldUserAdvisoryLocks = (pid: number) => drizzleSql<{ held: number }>`
      select count(*)::int as held
      from pg_locks
      where locktype = 'advisory'
        and pid = ${pid}
        and objsubid = 1
        and mode = 'ExclusiveLock'
        and granted
        and classid::bigint = ((hashtext(${user.id})::bigint >> 32) & 4294967295)
        and objid::bigint = (hashtext(${user.id})::bigint & 4294967295)
    `;

    const backendPid = await db.transaction(async (tx) => {
      const txRepo = new DrizzleUserRepository(tx);
      const [backend] = await tx.execute<{ pid: number }>(
        drizzleSql`select pg_backend_pid() as pid`,
      );
      if (!backend) throw new Error('Expected a backend pid');

      await expect(
        txRepo.acquireSubscriptionWriteLock(user.id),
      ).resolves.toBeUndefined();

      const [inside] = await tx.execute(heldUserAdvisoryLocks(backend.pid));
      expect(inside).toEqual({ held: 1 });
      return backend.pid;
    });

    // A transaction-scoped lock must not survive the commit on the backend
    // that acquired it (a session-level lock would).
    const [outside] = await db.execute(heldUserAdvisoryLocks(backendPid));
    expect(outside).toEqual({ held: 0 });
  });
});
