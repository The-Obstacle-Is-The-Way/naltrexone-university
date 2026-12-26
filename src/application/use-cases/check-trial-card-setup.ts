import type {
  SubscriptionRepository,
  TrialPaymentMethodSetupOperationRepository,
  TrialPaymentMethodSetupTerminalReason,
} from '@/src/application/ports/repositories';

export type CheckTrialCardSetupInput = { userId: string };
export type CheckTrialCardSetupOutput =
  | { status: 'none' }
  | { status: 'confirming' }
  | { status: 'saved' }
  | { status: 'refused'; reason: TrialPaymentMethodSetupTerminalReason };

/**
 * DEBT-414 F19b: what became of the learner's last add-card page for their
 * current subscription. A refused card is final, so it must not read as one
 * the provider is still confirming.
 */
export class CheckTrialCardSetupUseCase {
  constructor(
    private readonly subscriptions: SubscriptionRepository,
    private readonly operations: TrialPaymentMethodSetupOperationRepository,
  ) {}

  async execute(
    input: CheckTrialCardSetupInput,
  ): Promise<CheckTrialCardSetupOutput> {
    const stripeSubscriptionId =
      await this.subscriptions.findExternalSubscriptionIdByUserId(input.userId);
    if (!stripeSubscriptionId) return { status: 'none' };

    const outcome = await this.operations.findLatestOutcome({
      userId: input.userId,
      stripeSubscriptionId,
    });
    if (outcome?.terminalReason) {
      return { status: 'refused', reason: outcome.terminalReason };
    }
    switch (outcome?.status) {
      case 'pending':
      case 'processing':
        return { status: 'confirming' };
      case 'completed':
        return { status: 'saved' };
      default:
        return { status: 'none' };
    }
  }
}
