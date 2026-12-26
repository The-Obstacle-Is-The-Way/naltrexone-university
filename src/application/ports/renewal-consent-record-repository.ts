import type {
  NewRenewalConsentRecord,
  RenewalConsentRecord,
} from '@/src/domain/entities';

export type RenewalConsentSourceLookup =
  | {
      checkoutSessionId: string;
      setupSessionId?: never;
      applicationSourceId?: never;
    }
  | {
      checkoutSessionId?: never;
      setupSessionId: string;
      applicationSourceId?: never;
    }
  | {
      checkoutSessionId?: never;
      setupSessionId?: never;
      applicationSourceId: string;
    };

export type TrialCheckoutConsentQuery = {
  userId: string;
  externalSubscriptionId: string;
  plan: RenewalConsentRecord['plan'];
  trialEndsAt: Date;
};

export interface RenewalConsentRecordRepository {
  save(input: NewRenewalConsentRecord): Promise<RenewalConsentRecord>;
  findById(id: string): Promise<RenewalConsentRecord | null>;
  findBySource(
    source: RenewalConsentSourceLookup,
  ): Promise<RenewalConsentRecord | null>;
  /**
   * DEBT-414 F19b: whether this buyer agreed to this subscription's plan and
   * exact trial end at checkout. Without it, no card is saved on the trial.
   */
  hasTrialCheckoutConsent(input: TrialCheckoutConsentQuery): Promise<boolean>;
  markSubscriptionTerminated(input: {
    externalSubscriptionId: string;
    terminatedAt: Date;
  }): Promise<number>;
  pruneExpired(input: { before: Date; limit: number }): Promise<number>;
}
