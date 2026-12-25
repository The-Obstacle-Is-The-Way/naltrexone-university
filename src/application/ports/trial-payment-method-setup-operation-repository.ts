import type { SubscriptionPlan } from '@/src/domain/value-objects';

export type TrialPaymentMethodSetupOperationStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'terminal'
  | 'expired';

// BUG-364 (DEBT-414 F22): a completion after a scheduled cancellation, or for
// a subscription that no longer runs, ends terminal too, since the renewal its
// consent describes will not happen. DEBT-414 F19b: so does one too late for
// the trial, or for a trial that now ends at another time, since the learner
// agreed to a charge at one instant.
export type TrialPaymentMethodSetupTerminalReason =
  | 'billing_ownership_mismatch'
  | 'subscription_inactive'
  | 'trial_cancellation_scheduled'
  | 'trial_end_changed'
  | 'trial_ended';

export type TrialPaymentMethodSetupOperationInput = {
  sessionId: string;
  userId: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  plan: SubscriptionPlan;
  amountCents: number;
  currency: 'usd';
  frequency: 'month' | 'year';
  trialEndsAt: Date;
  disclosureSnapshot: string;
  disclosureVersion: string;
  termsVersion: string;
  termsHash: string;
  cancellationMethod: string;
};

export type TrialPaymentMethodSetupOperation =
  TrialPaymentMethodSetupOperationInput & {
    status: TrialPaymentMethodSetupOperationStatus;
    claimId: string | null;
    claimedAt: Date | null;
    stripePaymentMethodId: string | null;
    paymentMethodAttachedAt: Date | null;
    subscriptionDefaultSetAt: Date | null;
    completedAt: Date | null;
    terminalAt: Date | null;
    terminalReason: TrialPaymentMethodSetupTerminalReason | null;
    expiredAt: Date | null;
  };

export type ClaimTrialPaymentMethodSetupOperationInput = {
  sessionId: string;
  claimId: string;
  claimedAt: Date;
  staleBefore: Date;
};

export type MarkTrialPaymentMethodAttachedInput = {
  sessionId: string;
  claimId: string;
  stripePaymentMethodId: string;
  attachedAt: Date;
};

export type MarkTrialSubscriptionDefaultSetInput = {
  sessionId: string;
  claimId: string;
  selectedAt: Date;
};

export type CompleteTrialPaymentMethodSetupOperationInput = {
  sessionId: string;
  claimId: string;
  completedAt: Date;
};

export type MarkTrialPaymentMethodSetupTerminalInput = {
  sessionId: string;
  claimId: string;
  reason: TrialPaymentMethodSetupTerminalReason;
  terminalAt: Date;
};

export type MarkTrialPaymentMethodSetupExpiredInput = {
  sessionId: string;
  expiredAt: Date;
};

// BUG-308: a trial has a saved card once an add-card operation for that
// learner and that Stripe subscription set it as the subscription's default.
// DEBT-414 F19b reads the last change to any of them the same way.
export type TrialSubscriptionDefaultQuery = {
  userId: string;
  stripeSubscriptionId: string;
};

export type TrialPaymentMethodSetupOutcome = Pick<
  TrialPaymentMethodSetupOperation,
  'status' | 'terminalReason'
>;

export type PruneExpiredTrialPaymentMethodSetupsInput = {
  expiredBefore: Date;
  limit: number;
};

export interface TrialPaymentMethodSetupOperationRepository {
  createPending(input: TrialPaymentMethodSetupOperationInput): Promise<void>;
  findBySessionId(
    sessionId: string,
  ): Promise<TrialPaymentMethodSetupOperation | null>;
  claim(
    input: ClaimTrialPaymentMethodSetupOperationInput,
  ): Promise<TrialPaymentMethodSetupOperation | null>;
  markPaymentMethodAttached(
    input: MarkTrialPaymentMethodAttachedInput,
  ): Promise<void>;
  markSubscriptionDefaultSet(
    input: MarkTrialSubscriptionDefaultSetInput,
  ): Promise<void>;
  markCompleted(
    input: CompleteTrialPaymentMethodSetupOperationInput,
  ): Promise<void>;
  markTerminal(input: MarkTrialPaymentMethodSetupTerminalInput): Promise<void>;
  markExpired(input: MarkTrialPaymentMethodSetupExpiredInput): Promise<boolean>;
  hasSubscriptionDefaultSet(
    input: TrialSubscriptionDefaultQuery,
  ): Promise<boolean>;
  /**
   * DEBT-414 F19b: how the operation that changed last stands, so Billing can
   * say what became of a finished add-card page; null when there is none.
   */
  findLatestOutcome(
    input: TrialSubscriptionDefaultQuery,
  ): Promise<TrialPaymentMethodSetupOutcome | null>;
  pruneExpired(
    input: PruneExpiredTrialPaymentMethodSetupsInput,
  ): Promise<number>;
}
