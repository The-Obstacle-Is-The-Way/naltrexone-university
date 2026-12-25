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

export interface RenewalConsentRecordRepository {
  save(input: NewRenewalConsentRecord): Promise<RenewalConsentRecord>;
  findById(id: string): Promise<RenewalConsentRecord | null>;
  findBySource(
    source: RenewalConsentSourceLookup,
  ): Promise<RenewalConsentRecord | null>;
  /**
   * DEBT-414 F19b: whether checkout recorded consent for this subscription's
   * trial and that exact end. Without it, no card is saved on the trial.
   */
  hasTrialCheckoutConsent(input: {
    externalSubscriptionId: string;
    trialEndsAt: Date;
  }): Promise<boolean>;
  markSubscriptionTerminated(input: {
    externalSubscriptionId: string;
    terminatedAt: Date;
  }): Promise<number>;
  pruneExpired(input: { before: Date; limit: number }): Promise<number>;
}
