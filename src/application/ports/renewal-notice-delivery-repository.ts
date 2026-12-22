import type {
  NewRenewalNoticeDelivery,
  RenewalNoticeDelivery,
} from '@/src/domain/entities';

export type ClaimRenewalNoticeDeliveryInput = {
  id: string;
  attemptId: string;
  startedAt: Date;
};

export type RenewalNoticeFailureClass =
  | 'payload_integrity_failure'
  | 'provider_non_acceptance'
  | 'provider_terminal_failure'
  | 'provider_outcome_unknown'
  | 'stale_processing_claim'
  | 'notice_superseded'
  | 'notice_deadline_passed'
  | RenewalNoticeProviderFailureClass;

// DEBT-414 F07: what the email provider later reports about a message it
// accepted. A bounce, a send failure or a suppressed address means the notice
// did not reach its reader.
export type RenewalNoticeProviderFailureClass =
  | 'provider_bounced'
  | 'provider_send_failed'
  | 'provider_suppressed';

export type RenewalNoticeProviderOutcome =
  | { kind: 'delivered' }
  | {
      kind: 'failed';
      failureClass: RenewalNoticeProviderFailureClass;
      failureCode: string;
    };

// 'unknown': neither the email ID nor the tag names a notice.
export type RecordRenewalNoticeProviderOutcomeResult =
  | 'recorded'
  | 'unchanged'
  | 'unknown';

export type MarkRenewalNoticeDeliveryFailureInput = {
  id: string;
  attemptId: string;
  failureClass: RenewalNoticeFailureClass;
  failureCode: string;
  failedAt: Date;
};

export interface RenewalNoticeDeliveryRepository {
  saveQueued(input: NewRenewalNoticeDelivery): Promise<RenewalNoticeDelivery>;
  findById(id: string): Promise<RenewalNoticeDelivery | null>;
  findDue(input: {
    now: Date;
    limit: number;
  }): Promise<RenewalNoticeDelivery[]>;
  claim(
    input: ClaimRenewalNoticeDeliveryInput,
  ): Promise<RenewalNoticeDelivery | null>;
  /**
   * Ends an attempt that holds the notice's claim, as the other three marks
   * do. The provider's report can arrive first (DEBT-414 F21): it is the
   * stronger evidence, so it stands, and the notice is returned as reported,
   * with its `providerEventId`. Any other lost claim is a `CONFLICT`.
   *
   * The exception is a failure reported for another email than the one
   * accepted here. That is an earlier send whose email ID was never stored, so
   * the accepted email replaces it. A delivery stands: the notice arrived.
   */
  markAccepted(input: {
    id: string;
    attemptId: string;
    providerEventId: string;
    completedAt: Date;
  }): Promise<RenewalNoticeDelivery>;
  markTransientFailure(
    input: MarkRenewalNoticeDeliveryFailureInput & { nextAttemptAt: Date },
  ): Promise<RenewalNoticeDelivery>;
  markTerminalFailure(
    input: MarkRenewalNoticeDeliveryFailureInput,
  ): Promise<RenewalNoticeDelivery>;
  markOutcomeUnknown(
    input: MarkRenewalNoticeDeliveryFailureInput,
  ): Promise<RenewalNoticeDelivery>;
  /**
   * Records the provider's report on a notice, found by the email ID the
   * provider returned on acceptance. Delivery moves `accepted` to
   * `delivered`. A failure moves `accepted` or `delivered` to
   * `terminal_failure`, because a late bounce means the notice did not arrive.
   * Anything else, including a delivery report after a failure, is unchanged,
   * so redelivered or reordered reports are harmless.
   *
   * `deliveryId` is the notice the email's tag names, if it has one. It finds
   * a notice that has no email ID stored, settles it and stores the ID. A
   * delivery is true of the notice whatever its status. A failure is not taken
   * where the provider refused the latest request (`transient_failure`,
   * `terminal_failure`), which sent nothing. A report on a send that a requeue
   * replaced, whose email ID the audit keeps, changes nothing.
   */
  recordProviderOutcome(input: {
    providerEventId: string;
    deliveryId?: string | undefined;
    outcome: RenewalNoticeProviderOutcome;
    observedAt: Date;
  }): Promise<RecordRenewalNoticeProviderOutcomeResult>;
  markStaleProcessingUnknown(input: {
    staleBefore: Date;
    observedAt: Date;
    limit: number;
  }): Promise<number>;
  requeue(input: {
    id: string;
    /** The count inspected before checking provider evidence. */
    expectedAttemptCount: number;
    reason: string;
    requeuedBy: string;
    requeuedAt: Date;
    confirmedNoSend: boolean;
  }): Promise<RenewalNoticeDelivery>;
}
