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
  TrialSubscriptionDefaultQuery,
} from '@/src/application/ports/trial-payment-method-setup-operation-repository';

function cloneOperation(
  operation: TrialPaymentMethodSetupOperation,
): TrialPaymentMethodSetupOperation {
  return {
    ...operation,
    trialEndsAt: new Date(operation.trialEndsAt),
    claimedAt: operation.claimedAt ? new Date(operation.claimedAt) : null,
    paymentMethodAttachedAt: operation.paymentMethodAttachedAt
      ? new Date(operation.paymentMethodAttachedAt)
      : null,
    subscriptionDefaultSetAt: operation.subscriptionDefaultSetAt
      ? new Date(operation.subscriptionDefaultSetAt)
      : null,
    completedAt: operation.completedAt ? new Date(operation.completedAt) : null,
    terminalAt: operation.terminalAt ? new Date(operation.terminalAt) : null,
    expiredAt: operation.expiredAt ? new Date(operation.expiredAt) : null,
  };
}

function immutableSnapshot(operation: TrialPaymentMethodSetupOperationInput) {
  return JSON.stringify({
    sessionId: operation.sessionId,
    userId: operation.userId,
    stripeCustomerId: operation.stripeCustomerId,
    stripeSubscriptionId: operation.stripeSubscriptionId,
    plan: operation.plan,
    amountCents: operation.amountCents,
    currency: operation.currency,
    frequency: operation.frequency,
    trialEndsAt: operation.trialEndsAt.toISOString(),
    disclosureSnapshot: operation.disclosureSnapshot,
    disclosureVersion: operation.disclosureVersion,
    termsVersion: operation.termsVersion,
    termsHash: operation.termsHash,
    cancellationMethod: operation.cancellationMethod,
  });
}

export class FakeTrialPaymentMethodSetupOperationRepository
  implements TrialPaymentMethodSetupOperationRepository
{
  // In the order each operation last changed.
  private readonly bySessionId = new Map<
    string,
    TrialPaymentMethodSetupOperation
  >();

  snapshot(): TrialPaymentMethodSetupOperation[] {
    return Array.from(this.bySessionId.values(), cloneOperation);
  }

  restore(operations: readonly TrialPaymentMethodSetupOperation[]): void {
    this.bySessionId.clear();
    for (const operation of operations) {
      this.bySessionId.set(operation.sessionId, cloneOperation(operation));
    }
  }

  async createPending(
    input: TrialPaymentMethodSetupOperationInput,
  ): Promise<void> {
    const existing = this.bySessionId.get(input.sessionId);
    if (existing) {
      if (immutableSnapshot(existing) !== immutableSnapshot(input)) {
        throw new ApplicationError(
          'CONFLICT',
          'Trial payment-method setup snapshot changed for Checkout Session',
        );
      }
      return;
    }

    this.store({
      ...input,
      trialEndsAt: new Date(input.trialEndsAt),
      status: 'pending',
      claimId: null,
      claimedAt: null,
      stripePaymentMethodId: null,
      paymentMethodAttachedAt: null,
      subscriptionDefaultSetAt: null,
      completedAt: null,
      terminalAt: null,
      terminalReason: null,
      expiredAt: null,
    });
  }

  async findBySessionId(
    sessionId: string,
  ): Promise<TrialPaymentMethodSetupOperation | null> {
    const operation = this.bySessionId.get(sessionId);
    return operation ? cloneOperation(operation) : null;
  }

  async hasSubscriptionDefaultSet({
    userId,
    stripeSubscriptionId,
  }: TrialSubscriptionDefaultQuery): Promise<boolean> {
    return Array.from(this.bySessionId.values()).some(
      (operation) =>
        operation.userId === userId &&
        operation.stripeSubscriptionId === stripeSubscriptionId &&
        operation.subscriptionDefaultSetAt !== null &&
        operation.status !== 'terminal',
    );
  }

  async findLatestOutcome({
    userId,
    stripeSubscriptionId,
  }: TrialSubscriptionDefaultQuery): Promise<TrialPaymentMethodSetupOutcome | null> {
    const latest = Array.from(this.bySessionId.values()).findLast(
      (operation) =>
        operation.userId === userId &&
        operation.stripeSubscriptionId === stripeSubscriptionId,
    );
    return latest
      ? { status: latest.status, terminalReason: latest.terminalReason }
      : null;
  }

  async claim({
    sessionId,
    claimId,
    claimedAt,
    staleBefore,
  }: ClaimTrialPaymentMethodSetupOperationInput): Promise<TrialPaymentMethodSetupOperation | null> {
    const operation = this.bySessionId.get(sessionId);
    if (
      !operation ||
      operation.status === 'completed' ||
      operation.status === 'terminal' ||
      operation.status === 'expired'
    ) {
      return null;
    }
    if (
      operation.status === 'processing' &&
      operation.claimedAt &&
      operation.claimedAt >= staleBefore
    ) {
      return null;
    }

    const claimed: TrialPaymentMethodSetupOperation = {
      ...operation,
      status: 'processing',
      claimId,
      claimedAt: new Date(claimedAt),
    };
    this.store(claimed);
    return cloneOperation(claimed);
  }

  async markPaymentMethodAttached({
    sessionId,
    claimId,
    stripePaymentMethodId,
    attachedAt,
  }: MarkTrialPaymentMethodAttachedInput): Promise<void> {
    const operation = this.requireClaim(sessionId, claimId);
    this.store({
      ...operation,
      stripePaymentMethodId,
      paymentMethodAttachedAt: new Date(attachedAt),
    });
  }

  async markSubscriptionDefaultSet({
    sessionId,
    claimId,
    selectedAt,
  }: MarkTrialSubscriptionDefaultSetInput): Promise<void> {
    const operation = this.requireClaim(sessionId, claimId);
    this.store({
      ...operation,
      subscriptionDefaultSetAt: new Date(selectedAt),
    });
  }

  async markCompleted({
    sessionId,
    claimId,
    completedAt,
  }: CompleteTrialPaymentMethodSetupOperationInput): Promise<void> {
    const operation = this.requireClaim(sessionId, claimId);
    this.store({
      ...operation,
      status: 'completed',
      completedAt: new Date(completedAt),
    });
  }

  async markTerminal({
    sessionId,
    claimId,
    reason,
    terminalAt,
  }: MarkTrialPaymentMethodSetupTerminalInput): Promise<void> {
    const operation = this.requireClaim(sessionId, claimId);
    this.store({
      ...operation,
      status: 'terminal',
      terminalReason: reason,
      terminalAt: new Date(terminalAt),
    });
  }

  async markExpired({
    sessionId,
    expiredAt,
  }: MarkTrialPaymentMethodSetupExpiredInput): Promise<boolean> {
    const operation = this.bySessionId.get(sessionId);
    if (operation?.status !== 'pending') return false;
    this.store({
      ...operation,
      status: 'expired',
      expiredAt: new Date(expiredAt),
    });
    return true;
  }

  async pruneExpired({
    expiredBefore,
    limit,
  }: PruneExpiredTrialPaymentMethodSetupsInput): Promise<number> {
    const eligible = Array.from(this.bySessionId.values())
      .filter(
        (operation) =>
          operation.status === 'expired' &&
          operation.expiredAt !== null &&
          operation.expiredAt < expiredBefore,
      )
      .sort(
        (left, right) =>
          (left.expiredAt?.getTime() ?? 0) - (right.expiredAt?.getTime() ?? 0),
      )
      .slice(0, Math.max(0, limit));
    for (const operation of eligible) {
      this.bySessionId.delete(operation.sessionId);
    }
    return eligible.length;
  }

  private store(operation: TrialPaymentMethodSetupOperation): void {
    this.bySessionId.delete(operation.sessionId);
    this.bySessionId.set(operation.sessionId, operation);
  }

  private requireClaim(
    sessionId: string,
    claimId: string,
  ): TrialPaymentMethodSetupOperation {
    const operation = this.bySessionId.get(sessionId);
    if (operation?.status !== 'processing' || operation.claimId !== claimId) {
      throw new ApplicationError(
        'CONFLICT',
        'Trial payment-method setup operation is not owned by this claim',
      );
    }
    return operation;
  }
}
