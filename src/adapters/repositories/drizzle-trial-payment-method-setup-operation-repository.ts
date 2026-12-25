import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  lt,
  ne,
  or,
} from 'drizzle-orm';
import { trialPaymentMethodSetupOperations } from '@/db/schema';
import type { DrizzleDb } from '@/src/adapters/shared/database-types';
import { ApplicationError } from '@/src/application/errors';
import type {
  ClaimTrialPaymentMethodSetupOperationInput,
  CompleteTrialPaymentMethodSetupOperationInput,
  MarkTrialPaymentMethodAttachedInput,
  MarkTrialPaymentMethodSetupExpiredInput,
  MarkTrialPaymentMethodSetupTerminalInput,
  MarkTrialSubscriptionDefaultSetInput,
  PruneExpiredTrialPaymentMethodSetupsInput,
  TrialPaymentMethodSetupOperation,
  TrialPaymentMethodSetupOperationInput,
  TrialPaymentMethodSetupOperationRepository,
  TrialPaymentMethodSetupOutcome,
  TrialPaymentMethodSetupTerminalReason,
  TrialSubscriptionDefaultQuery,
} from '@/src/application/ports/repositories';

type OperationRow = typeof trialPaymentMethodSetupOperations.$inferSelect;

// Keyed by every reason, so a new reason fails to compile until it is read back.
const TERMINAL_REASONS: Record<TrialPaymentMethodSetupTerminalReason, true> = {
  billing_ownership_mismatch: true,
  subscription_inactive: true,
  trial_cancellation_scheduled: true,
  trial_end_changed: true,
  trial_ended: true,
};

function isTerminalReason(
  value: string,
): value is TrialPaymentMethodSetupTerminalReason {
  return Object.hasOwn(TERMINAL_REASONS, value);
}

function toOperation(row: OperationRow): TrialPaymentMethodSetupOperation {
  if (
    (row.plan !== 'monthly' && row.plan !== 'annual') ||
    row.currency !== 'usd' ||
    (row.frequency !== 'month' && row.frequency !== 'year') ||
    (row.terminalReason !== null && !isTerminalReason(row.terminalReason))
  ) {
    throw new ApplicationError(
      'INTERNAL_ERROR',
      'Invalid trial payment-method setup operation row',
    );
  }

  return {
    sessionId: row.sessionId,
    userId: row.userId,
    stripeCustomerId: row.stripeCustomerId,
    stripeSubscriptionId: row.stripeSubscriptionId,
    plan: row.plan,
    amountCents: row.amountCents,
    currency: row.currency,
    frequency: row.frequency,
    trialEndsAt: row.trialEndsAt,
    disclosureSnapshot: row.disclosureSnapshot,
    disclosureVersion: row.disclosureVersion,
    termsVersion: row.termsVersion,
    termsHash: row.termsHash,
    cancellationMethod: row.cancellationMethod,
    status: row.status,
    claimId: row.claimId,
    claimedAt: row.claimedAt,
    stripePaymentMethodId: row.stripePaymentMethodId,
    paymentMethodAttachedAt: row.paymentMethodAttachedAt,
    subscriptionDefaultSetAt: row.subscriptionDefaultSetAt,
    completedAt: row.completedAt,
    terminalAt: row.terminalAt,
    terminalReason: row.terminalReason,
    expiredAt: row.expiredAt,
  };
}

function snapshotsMatch(
  row: OperationRow,
  input: TrialPaymentMethodSetupOperationInput,
): boolean {
  return (
    row.sessionId === input.sessionId &&
    row.userId === input.userId &&
    row.stripeCustomerId === input.stripeCustomerId &&
    row.stripeSubscriptionId === input.stripeSubscriptionId &&
    row.plan === input.plan &&
    row.amountCents === input.amountCents &&
    row.currency === input.currency &&
    row.frequency === input.frequency &&
    row.trialEndsAt.getTime() === input.trialEndsAt.getTime() &&
    row.disclosureSnapshot === input.disclosureSnapshot &&
    row.disclosureVersion === input.disclosureVersion &&
    row.termsVersion === input.termsVersion &&
    row.termsHash === input.termsHash &&
    row.cancellationMethod === input.cancellationMethod
  );
}

export class DrizzleTrialPaymentMethodSetupOperationRepository
  implements TrialPaymentMethodSetupOperationRepository
{
  constructor(
    private readonly db: DrizzleDb,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createPending(
    input: TrialPaymentMethodSetupOperationInput,
  ): Promise<void> {
    const [inserted] = await this.db
      .insert(trialPaymentMethodSetupOperations)
      .values({ ...input, status: 'pending', updatedAt: this.now() })
      .onConflictDoNothing()
      .returning({ sessionId: trialPaymentMethodSetupOperations.sessionId });
    if (inserted) return;

    const existing =
      await this.db.query.trialPaymentMethodSetupOperations.findFirst({
        where: eq(trialPaymentMethodSetupOperations.sessionId, input.sessionId),
      });
    if (!existing) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Trial payment-method setup operation disappeared after conflict',
      );
    }
    if (!snapshotsMatch(existing, input)) {
      throw new ApplicationError(
        'CONFLICT',
        'Trial payment-method setup snapshot changed for Checkout Session',
      );
    }
  }

  async findBySessionId(
    sessionId: string,
  ): Promise<TrialPaymentMethodSetupOperation | null> {
    const row = await this.db.query.trialPaymentMethodSetupOperations.findFirst(
      {
        where: eq(trialPaymentMethodSetupOperations.sessionId, sessionId),
      },
    );
    return row ? toOperation(row) : null;
  }

  async hasSubscriptionDefaultSet({
    userId,
    stripeSubscriptionId,
  }: TrialSubscriptionDefaultQuery): Promise<boolean> {
    const row = await this.db.query.trialPaymentMethodSetupOperations.findFirst(
      {
        columns: { sessionId: true },
        where: and(
          eq(trialPaymentMethodSetupOperations.userId, userId),
          eq(
            trialPaymentMethodSetupOperations.stripeSubscriptionId,
            stripeSubscriptionId,
          ),
          isNotNull(trialPaymentMethodSetupOperations.subscriptionDefaultSetAt),
          // BUG-364: a terminal outcome detached the card, even one that an
          // earlier attempt had set as the default.
          ne(trialPaymentMethodSetupOperations.status, 'terminal'),
        ),
      },
    );
    return row !== undefined;
  }

  async findLatestOutcome({
    userId,
    stripeSubscriptionId,
  }: TrialSubscriptionDefaultQuery): Promise<TrialPaymentMethodSetupOutcome | null> {
    const row = await this.db.query.trialPaymentMethodSetupOperations.findFirst(
      {
        where: and(
          eq(trialPaymentMethodSetupOperations.userId, userId),
          eq(
            trialPaymentMethodSetupOperations.stripeSubscriptionId,
            stripeSubscriptionId,
          ),
        ),
        orderBy: [
          desc(trialPaymentMethodSetupOperations.updatedAt),
          desc(trialPaymentMethodSetupOperations.createdAt),
        ],
      },
    );
    if (!row) return null;
    const { status, terminalReason } = toOperation(row);
    return { status, terminalReason };
  }

  async claim({
    sessionId,
    claimId,
    claimedAt,
    staleBefore,
  }: ClaimTrialPaymentMethodSetupOperationInput): Promise<TrialPaymentMethodSetupOperation | null> {
    const [row] = await this.db
      .update(trialPaymentMethodSetupOperations)
      .set({
        status: 'processing',
        claimId,
        claimedAt,
        updatedAt: claimedAt,
      })
      .where(
        and(
          eq(trialPaymentMethodSetupOperations.sessionId, sessionId),
          or(
            eq(trialPaymentMethodSetupOperations.status, 'pending'),
            and(
              eq(trialPaymentMethodSetupOperations.status, 'processing'),
              lt(trialPaymentMethodSetupOperations.claimedAt, staleBefore),
            ),
          ),
        ),
      )
      .returning();
    return row ? toOperation(row) : null;
  }

  async markPaymentMethodAttached({
    sessionId,
    claimId,
    stripePaymentMethodId,
    attachedAt,
  }: MarkTrialPaymentMethodAttachedInput): Promise<void> {
    await this.updateClaimedOperation(sessionId, claimId, {
      stripePaymentMethodId,
      paymentMethodAttachedAt: attachedAt,
      updatedAt: attachedAt,
    });
  }

  async markSubscriptionDefaultSet({
    sessionId,
    claimId,
    selectedAt,
  }: MarkTrialSubscriptionDefaultSetInput): Promise<void> {
    await this.updateClaimedOperation(sessionId, claimId, {
      subscriptionDefaultSetAt: selectedAt,
      updatedAt: selectedAt,
    });
  }

  async markCompleted({
    sessionId,
    claimId,
    completedAt,
  }: CompleteTrialPaymentMethodSetupOperationInput): Promise<void> {
    await this.updateClaimedOperation(sessionId, claimId, {
      status: 'completed',
      completedAt,
      updatedAt: completedAt,
    });
  }

  async markTerminal({
    sessionId,
    claimId,
    reason,
    terminalAt,
  }: MarkTrialPaymentMethodSetupTerminalInput): Promise<void> {
    await this.updateClaimedOperation(sessionId, claimId, {
      status: 'terminal',
      terminalReason: reason,
      terminalAt,
      updatedAt: terminalAt,
    });
  }

  async markExpired({
    sessionId,
    expiredAt,
  }: MarkTrialPaymentMethodSetupExpiredInput): Promise<boolean> {
    const [updated] = await this.db
      .update(trialPaymentMethodSetupOperations)
      .set({ status: 'expired', expiredAt, updatedAt: expiredAt })
      .where(
        and(
          eq(trialPaymentMethodSetupOperations.sessionId, sessionId),
          eq(trialPaymentMethodSetupOperations.status, 'pending'),
        ),
      )
      .returning({ sessionId: trialPaymentMethodSetupOperations.sessionId });
    return Boolean(updated);
  }

  async pruneExpired({
    expiredBefore,
    limit,
  }: PruneExpiredTrialPaymentMethodSetupsInput): Promise<number> {
    const eligible = await this.db
      .select({ sessionId: trialPaymentMethodSetupOperations.sessionId })
      .from(trialPaymentMethodSetupOperations)
      .where(
        and(
          eq(trialPaymentMethodSetupOperations.status, 'expired'),
          lt(trialPaymentMethodSetupOperations.expiredAt, expiredBefore),
        ),
      )
      .orderBy(asc(trialPaymentMethodSetupOperations.expiredAt))
      .limit(Math.max(0, limit));
    if (eligible.length === 0) return 0;

    const deleted = await this.db
      .delete(trialPaymentMethodSetupOperations)
      .where(
        and(
          eq(trialPaymentMethodSetupOperations.status, 'expired'),
          lt(trialPaymentMethodSetupOperations.expiredAt, expiredBefore),
          inArray(
            trialPaymentMethodSetupOperations.sessionId,
            eligible.map((row) => row.sessionId),
          ),
        ),
      )
      .returning({ sessionId: trialPaymentMethodSetupOperations.sessionId });
    return deleted.length;
  }

  private async updateClaimedOperation(
    sessionId: string,
    claimId: string,
    values: Partial<typeof trialPaymentMethodSetupOperations.$inferInsert>,
  ): Promise<void> {
    const [updated] = await this.db
      .update(trialPaymentMethodSetupOperations)
      .set(values)
      .where(
        and(
          eq(trialPaymentMethodSetupOperations.sessionId, sessionId),
          eq(trialPaymentMethodSetupOperations.status, 'processing'),
          eq(trialPaymentMethodSetupOperations.claimId, claimId),
        ),
      )
      .returning({ sessionId: trialPaymentMethodSetupOperations.sessionId });
    if (!updated) {
      throw new ApplicationError(
        'CONFLICT',
        'Trial payment-method setup operation is not owned by this claim',
      );
    }
  }
}
