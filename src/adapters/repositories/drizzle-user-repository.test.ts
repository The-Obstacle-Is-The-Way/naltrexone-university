import { PgRelationalQuery } from 'drizzle-orm/pg-core/query-builders/query';
import { drizzle, PostgresJsPreparedQuery } from 'drizzle-orm/postgres-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schema from '@/db/schema';
import {
  ApplicationError,
  UserEmailOwnershipConflictError,
} from '@/src/application/errors';
import { installMockTransactionBoundary } from '@/tests/shared/drizzle-mock-transaction';
import { DrizzleUserRepository } from './drizzle-user-repository';

// Only driver-response and error translation that real Postgres cannot force
// belongs here. The real prepared-query boundary supplies the fault; SQL
// behavior (find, lock, upsert clock guard, email ownership conflicts, delete,
// advisory lock) and transaction commit/rollback are covered in
// tests/integration/user-repository.integration.test.ts, and concurrent
// sessions in tests/integration/user-repository-concurrency.integration.test.ts.
const repo = new DrizzleUserRepository(drizzle.mock({ schema }));

// BUG-391: each upsert attempt first updates the user's row, which answers
// with no row when the user has none. It then inserts with ON CONFLICT DO
// NOTHING, which answers with no row when the user's row has appeared since
// or another row holds the email. Only then does the upsert run, and it is
// the statement most of these faults come from.
const findsNoRow = () =>
  vi
    .mocked(PostgresJsPreparedQuery.prototype.execute)
    .mockResolvedValueOnce([]);
const reachesTheUpsert = () => findsNoRow().mockResolvedValueOnce([]);

beforeEach(() => {
  installMockTransactionBoundary();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('DrizzleUserRepository error translation', () => {
  it('throws INTERNAL_ERROR when the upsert returning clause yields no rows', async () => {
    reachesTheUpsert().mockResolvedValueOnce([]);

    const promise = repo.upsertByClerkId('clerk_1', 'a@example.com');
    await expect(promise).rejects.toBeInstanceOf(ApplicationError);
    await expect(promise).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    // The empty results must have come from the boundary, not from a wrapper
    // failure that never reached it.
    expect(PostgresJsPreparedQuery.prototype.execute).toHaveBeenCalledTimes(3);
  });

  it('maps a unique violation outside the email constraint to CONFLICT', async () => {
    reachesTheUpsert().mockRejectedValueOnce({ code: '23505' });

    const promise = repo.upsertByClerkId('clerk_1', 'new@example.com');
    await expect(promise).rejects.toBeInstanceOf(ApplicationError);
    await expect(promise).rejects.toMatchObject({ code: 'CONFLICT' });
    // Only an email conflict with the same user is retried (BUG-320).
    expect(PostgresJsPreparedQuery.prototype.execute).toHaveBeenCalledTimes(3);
  });

  it('maps an email unique violation whose owner lookup fails to INTERNAL_ERROR with the lookup cause', async () => {
    const lookupError = new Error('lookup boom');
    reachesTheUpsert()
      .mockRejectedValueOnce({
        code: '23505',
        constraint_name: 'users_email_uq',
      })
      .mockRejectedValueOnce(lookupError);

    const promise = repo.upsertByClerkId('clerk_2', 'a@example.com');
    await expect(promise).rejects.toBeInstanceOf(ApplicationError);
    await expect(promise).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      cause: lookupError,
    });
  });

  // BUG-320: two requests for one user can reach the upsert's insert at once.
  // The loser trips the email index; the row is its own, so it tries once
  // more. Statements fail or answer at the prepared-query spy; the owner
  // lookup is a relational read, answered at its own execute().
  describe('an email conflict with the same user', () => {
    const emailConflict = { code: '23505', constraint_name: 'users_email_uq' };
    const row = {
      id: '0b9a3f9e-5d55-4bd5-9a52-4d3d0e6f8a11',
      clerkUserId: 'clerk_1',
      email: 'a@example.com',
      createdAt: new Date('2026-10-06T00:00:00Z'),
      updatedAt: new Date('2026-10-06T00:00:00Z'),
    };
    const ownerLookups = () => vi.spyOn(PgRelationalQuery.prototype, 'execute');

    it('retries once when its own row holds the email', async () => {
      const lookups = ownerLookups().mockResolvedValueOnce({
        clerkUserId: 'clerk_1',
      });
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);
      // The retry's update finds the winner's row.
      vi.mocked(
        PostgresJsPreparedQuery.prototype.execute,
      ).mockResolvedValueOnce([row]);

      await expect(
        repo.upsertByClerkId('clerk_1', 'a@example.com'),
      ).resolves.toMatchObject({ id: row.id, email: row.email });
      expect(PostgresJsPreparedQuery.prototype.execute).toHaveBeenCalledTimes(
        4,
      );
      expect(lookups).toHaveBeenCalledTimes(1);
    });

    // No owner means the row went away after it won, perhaps by a deletion,
    // so a retry could bring back a deleted user.
    it('does not retry when no row holds the email any more', async () => {
      ownerLookups().mockResolvedValueOnce(undefined);
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);

      await expect(
        repo.upsertByClerkId('clerk_1', 'a@example.com'),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(PostgresJsPreparedQuery.prototype.execute).toHaveBeenCalledTimes(
        3,
      );
    });

    it('refuses a retry that conflicts with another identity', async () => {
      ownerLookups()
        .mockResolvedValueOnce({ clerkUserId: 'clerk_1' })
        .mockResolvedValueOnce({ clerkUserId: 'clerk_other' });
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);

      await expect(
        repo.upsertByClerkId('clerk_1', 'a@example.com'),
      ).rejects.toBeInstanceOf(UserEmailOwnershipConflictError);
    });

    it('maps an owner lookup that fails after the retry to INTERNAL_ERROR with its cause', async () => {
      const lookupError = new Error('lookup boom');
      ownerLookups()
        .mockResolvedValueOnce({ clerkUserId: 'clerk_1' })
        .mockRejectedValueOnce(lookupError);
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);

      await expect(
        repo.upsertByClerkId('clerk_1', 'a@example.com'),
      ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', cause: lookupError });
    });

    it('gives up after one retry', async () => {
      const lookups = ownerLookups()
        .mockResolvedValueOnce({ clerkUserId: 'clerk_1' })
        .mockResolvedValueOnce({ clerkUserId: 'clerk_1' });
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);

      await expect(
        repo.upsertByClerkId('clerk_1', 'a@example.com'),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(PostgresJsPreparedQuery.prototype.execute).toHaveBeenCalledTimes(
        6,
      );
      expect(lookups).toHaveBeenCalledTimes(2);
    });

    it('does not retry when another identity owns the email', async () => {
      ownerLookups().mockResolvedValueOnce({ clerkUserId: 'clerk_other' });
      reachesTheUpsert().mockRejectedValueOnce(emailConflict);

      await expect(
        repo.upsertByClerkId('clerk_1', 'a@example.com'),
      ).rejects.toBeInstanceOf(UserEmailOwnershipConflictError);
      expect(PostgresJsPreparedQuery.prototype.execute).toHaveBeenCalledTimes(
        3,
      );
    });

    // An existing user's row is updated by the first statement, so that is
    // where its new email meets another identity's row.
    it('refuses an email another identity owns when the update raises the conflict', async () => {
      ownerLookups().mockResolvedValueOnce({ clerkUserId: 'clerk_other' });
      vi.mocked(
        PostgresJsPreparedQuery.prototype.execute,
      ).mockRejectedValueOnce(emailConflict);

      await expect(
        repo.upsertByClerkId('clerk_1', 'a@example.com'),
      ).rejects.toBeInstanceOf(UserEmailOwnershipConflictError);
      expect(PostgresJsPreparedQuery.prototype.execute).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  it.each([
    {
      statement: 'the update',
      failAt: () => vi.mocked(PostgresJsPreparedQuery.prototype.execute),
    },
    { statement: 'the insert after it', failAt: findsNoRow },
    { statement: 'the upsert after both', failAt: reachesTheUpsert },
  ])(
    'preserves an unknown database error from $statement as the INTERNAL_ERROR cause',
    async ({ failAt }) => {
      const databaseError = new Error('boom');
      failAt().mockRejectedValueOnce(databaseError);

      const promise = repo.upsertByClerkId('clerk_1', 'new@example.com');
      await expect(promise).rejects.toBeInstanceOf(ApplicationError);
      await expect(promise).rejects.toMatchObject({
        code: 'INTERNAL_ERROR',
        cause: databaseError,
      });
    },
  );

  it('maps email update persistence failures to INTERNAL_ERROR', async () => {
    const databaseError = new Error('boom');
    vi.mocked(PostgresJsPreparedQuery.prototype.execute).mockRejectedValueOnce(
      databaseError,
    );

    await expect(
      repo.updateEmailByClerkId('clerk_1', 'new@example.com'),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', cause: databaseError });
  });

  it('throws INTERNAL_ERROR when the delete query throws', async () => {
    const databaseError = new Error('boom');
    vi.mocked(PostgresJsPreparedQuery.prototype.execute).mockRejectedValueOnce(
      databaseError,
    );

    const promise = repo.deleteByClerkId('clerk_1');
    await expect(promise).rejects.toBeInstanceOf(ApplicationError);
    await expect(promise).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      cause: databaseError,
    });
  });

  it('preserves the driver error as cause so deadlock SQLSTATEs stay observable', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), {
      code: '40P01',
    });
    vi.mocked(PostgresJsPreparedQuery.prototype.execute).mockRejectedValueOnce(
      deadlock,
    );

    await expect(repo.deleteByClerkId('clerk_1')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      cause: deadlock,
    });
  });
});
