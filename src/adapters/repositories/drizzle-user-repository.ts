import { eq, sql } from 'drizzle-orm';
import { users } from '@/db/schema';
import {
  ApplicationError,
  UserEmailOwnershipConflictError,
} from '@/src/application/errors';
import type {
  UpsertUserByClerkIdOptions,
  UserRepository,
} from '@/src/application/ports/repositories';
import type { User } from '@/src/domain/entities';
import type { DrizzleDb } from '../shared/database-types';
import {
  getPostgresConstraintName,
  isPostgresUniqueViolation,
} from './postgres-errors';
import { acquireSubscriptionWriteLock } from './subscription-write-lock';

export class DrizzleUserRepository implements UserRepository {
  constructor(
    private readonly db: DrizzleDb,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private toDomain(row: {
    id: string;
    email: string;
    createdAt: Date;
    updatedAt: Date;
  }): User {
    return {
      id: row.id,
      email: row.email,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapDbError(error: unknown): ApplicationError {
    if (error instanceof ApplicationError) return error;

    if (isPostgresUniqueViolation(error)) {
      return new ApplicationError(
        'CONFLICT',
        'User could not be upserted due to a uniqueness constraint',
      );
    }

    return new ApplicationError(
      'INTERNAL_ERROR',
      'Failed to ensure user row',
      undefined,
      { cause: error },
    );
  }

  // After a write trips users_email_uq: the Clerk user whose row holds the
  // email now, or null when none does. Undefined for any other error.
  private async emailOwnerAfterConflict(
    error: unknown,
    email: string,
  ): Promise<string | null | undefined> {
    if (
      !isPostgresUniqueViolation(error) ||
      getPostgresConstraintName(error) !== 'users_email_uq'
    ) {
      return undefined;
    }
    const owner = await this.db.query.users.findFirst({
      columns: { clerkUserId: true },
      where: eq(users.email, email),
    });
    return owner?.clerkUserId ?? null;
  }

  private emailWriteError(
    error: unknown,
    clerkId: string,
    owner: string | null | undefined,
  ): ApplicationError {
    if (owner && owner !== clerkId) {
      return new UserEmailOwnershipConflictError(owner, { cause: error });
    }
    return this.mapDbError(error);
  }

  private async mapEmailWriteError(
    error: unknown,
    clerkId: string,
    email: string,
  ): Promise<ApplicationError> {
    try {
      const owner = await this.emailOwnerAfterConflict(error, email);
      return this.emailWriteError(error, clerkId, owner);
    } catch (lookupError) {
      return this.mapDbError(lookupError);
    }
  }

  async findByClerkId(clerkId: string): Promise<User | null> {
    const row = await this.db.query.users.findFirst({
      where: eq(users.clerkUserId, clerkId),
    });

    return row ? this.toDomain(row) : null;
  }

  async findById(id: string): Promise<User | null> {
    const row = await this.db.query.users.findFirst({
      where: eq(users.id, id),
    });

    return row ? this.toDomain(row) : null;
  }

  async lockByClerkId(clerkId: string): Promise<User | null> {
    // Transaction precondition: FOR UPDATE protects the following identity
    // workflow only when this repository was constructed from its callback tx.
    const [row] = await this.db
      .select({
        id: users.id,
        email: users.email,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.clerkUserId, clerkId))
      .for('update');

    return row ? this.toDomain(row) : null;
  }

  async acquireSubscriptionWriteLock(userId: string): Promise<void> {
    // Transaction precondition: the shared xact lock spans later subscription
    // or deletion writes only when this repository is bound to the caller's tx.
    await acquireSubscriptionWriteLock(this.db, userId);
  }

  async upsertByClerkId(
    clerkId: string,
    email: string,
    options?: UpsertUserByClerkIdOptions,
  ): Promise<User> {
    const observedAt = options?.observedAt ?? this.now();
    try {
      return await this.upsertOnce(clerkId, email, observedAt);
    } catch (error) {
      let owner: string | null | undefined;
      try {
        owner = await this.emailOwnerAfterConflict(error, email);
      } catch (lookupError) {
        throw this.mapDbError(lookupError);
      }
      // BUG-320: first requests that reach the upsert's own insert together
      // can each insert the row. The loser trips the email index, not the
      // Clerk ID index the upsert resolves conflicts on. Postgres raises that
      // only once the winner has committed, so the lookup sees the winner's
      // row: this user's own. One more try then takes the update path. No
      // owner means the row went away since, perhaps by a deletion, so it is
      // not retried; another identity's email is still refused (BUG-284).
      // Since BUG-391 the upsert's insert runs only when the statements
      // before it found no row and inserted none, and the user still has no
      // row: the row vanished in between, or another identity's row held the
      // email. This retry is for those.
      if (owner !== clerkId) {
        throw this.emailWriteError(error, clerkId, owner);
      }
      try {
        return await this.upsertOnce(clerkId, email, observedAt);
      } catch (retryError) {
        throw await this.mapEmailWriteError(retryError, clerkId, email);
      }
    }
  }

  // What an observation of the email at `observedAt` writes to an existing
  // row: the email only when the observation is newer than the row, and the
  // later of the two times.
  private observedEmail(email: string, observedAt: Date) {
    const observedAtParam = sql.param(observedAt, users.updatedAt);
    return {
      email: sql`CASE WHEN ${users.updatedAt} < ${observedAtParam} THEN ${email} ELSE ${users.email} END`,
      updatedAt: sql`GREATEST(${users.updatedAt}, ${observedAtParam})`,
    };
  }

  private async upsertOnce(
    clerkId: string,
    email: string,
    observedAt: Date,
  ): Promise<User> {
    const newRow = {
      clerkUserId: clerkId,
      email,
      createdAt: observedAt,
      updatedAt: observedAt,
    };
    const observed = this.observedEmail(email, observedAt);
    const row = await this.db.transaction(async (tx) => {
      // An existing row is updated first, with what the upsert below would
      // write to it. The update locks the row until this transaction ends, so
      // a deletion that arrives now waits for it. A statement that only found
      // the row would leave it unlocked, and a deletion could then commit
      // before the next statement, which would insert the row again.
      const [updated] = await tx
        .update(users)
        .set(observed)
        .where(eq(users.clerkUserId, clerkId))
        .returning();
      if (updated) return updated;

      // BUG-391: no row the update could see, and a new user's first
      // requests arrive together.
      // The upsert below names one unique index, so its insert checks the
      // email index in full, and can wait there on another transaction while
      // that one waits on this unfinished insert. Three requests could close
      // that into a deadlock, which costs its victim a second, and two could
      // cost the loser an aborted transaction (BUG-320). With no conflict
      // target, Postgres treats every unique index alike and an insert never
      // waits that way: one request inserts, and the rest insert nothing and
      // go on to the upsert, which updates the winner's row.
      const [inserted] = await tx
        .insert(users)
        .values(newRow)
        .onConflictDoNothing()
        .returning();
      if (inserted) return inserted;

      // Another request inserted the row after the update looked, or another
      // identity holds the email, which this insert reports as it always has.
      // That row is not locked yet: if it is deleted before this statement
      // locks it, this statement inserts it again, as it could when it ran
      // alone. Provisioning under the tombstone lock closes that (DEBT-502).
      const [upserted] = await tx
        .insert(users)
        .values(newRow)
        .onConflictDoUpdate({ target: users.clerkUserId, set: observed })
        .returning();

      if (!upserted) {
        throw new ApplicationError(
          'INTERNAL_ERROR',
          'Failed to ensure user row',
        );
      }

      return upserted;
    });

    return this.toDomain(row);
  }

  async updateEmailByClerkId(
    clerkId: string,
    email: string,
    options?: UpsertUserByClerkIdOptions,
  ): Promise<User | null> {
    const observedAt = options?.observedAt ?? this.now();

    try {
      const row = await this.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(users)
          .set(this.observedEmail(email, observedAt))
          .where(eq(users.clerkUserId, clerkId))
          .returning();

        return updated ?? null;
      });

      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw await this.mapEmailWriteError(error, clerkId, email);
    }
  }

  async deleteByClerkId(clerkId: string): Promise<boolean> {
    try {
      const [deleted] = await this.db
        .delete(users)
        .where(eq(users.clerkUserId, clerkId))
        .returning({ id: users.id });

      return !!deleted;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      // Preserve the driver error (e.g. SQLSTATE 40P01 from a cascade lock
      // cycle) so failed-event rows and logs can distinguish deadlocks.
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Failed to delete user by clerkId',
        undefined,
        { cause: error },
      );
    }
  }
}
