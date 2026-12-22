import { ApplicationError } from '@/src/application/errors';
import type {
  ClaimRenewalNoticeDeliveryInput,
  MarkRenewalNoticeDeliveryFailureInput,
  RecordRenewalNoticeProviderOutcomeResult,
  RenewalNoticeDeliveryRepository,
  RenewalNoticeProviderOutcome,
} from '@/src/application/ports/renewal-notice-delivery-repository';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import { assertValidRenewalNoticeDeliveryPayload } from '@/src/application/shared/transactional-email-payload';
import type {
  NewRenewalNoticeDelivery,
  RenewalNoticeDelivery,
} from '@/src/domain/entities';
import { isValidRenewalNoticeDeliveryKeyShape } from '@/src/domain/entities';
import { FakeSha256Hasher } from './fake-sha256-hasher';

function cloneDelivery(delivery: RenewalNoticeDelivery): RenewalNoticeDelivery {
  return structuredClone(delivery);
}

function identityKey(delivery: NewRenewalNoticeDelivery): string {
  return delivery.noticeKind === 'acknowledgment'
    ? [
        delivery.noticeKind,
        delivery.consentRecordId,
        delivery.destination,
      ].join(':')
    : [
        delivery.noticeKind,
        delivery.externalSubscriptionId,
        delivery.applicableAt?.toISOString(),
        delivery.disclosureVersion,
        delivery.destination,
      ].join(':');
}

function immutableFieldsMatch(
  existing: RenewalNoticeDelivery,
  input: NewRenewalNoticeDelivery,
): boolean {
  return (
    identityKey(existing) === identityKey(input) &&
    existing.noticeKind === input.noticeKind &&
    existing.consentRecordId === input.consentRecordId &&
    existing.externalSubscriptionId === input.externalSubscriptionId &&
    existing.applicableAt?.getTime() === input.applicableAt?.getTime() &&
    existing.disclosureVersion === input.disclosureVersion &&
    existing.destination === input.destination &&
    existing.payloadSnapshot === input.payloadSnapshot &&
    existing.payloadHash === input.payloadHash
  );
}

export class FakeRenewalNoticeDeliveryRepository
  implements RenewalNoticeDeliveryRepository
{
  readonly records: RenewalNoticeDelivery[] = [];

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly hasher: Sha256Hasher = new FakeSha256Hasher(),
  ) {}

  snapshot(): RenewalNoticeDelivery[] {
    return this.records.map(cloneDelivery);
  }

  restore(snapshot: readonly RenewalNoticeDelivery[]): void {
    this.records.splice(0, this.records.length, ...snapshot.map(cloneDelivery));
  }

  async saveQueued(
    input: NewRenewalNoticeDelivery,
  ): Promise<RenewalNoticeDelivery> {
    assertValidRenewalNoticeDeliveryPayload(input, this.hasher);
    if (!isValidRenewalNoticeDeliveryKeyShape(input)) {
      throw new ApplicationError(
        'VALIDATION_ERROR',
        'Renewal notice delivery does not match its notice-kind key shape',
      );
    }
    const inputIdentity = identityKey(input);
    const existing = this.records.find(
      (record) =>
        record.id === input.id ||
        record.providerIdempotencyKey === input.providerIdempotencyKey ||
        identityKey(record) === inputIdentity,
    );
    if (existing) {
      if (!immutableFieldsMatch(existing, input)) {
        throw new ApplicationError(
          'CONFLICT',
          'Renewal notice delivery identity is bound to another payload',
        );
      }
      return cloneDelivery(existing);
    }

    const createdAt = this.now();
    const delivery: RenewalNoticeDelivery = {
      ...structuredClone(input),
      status: 'queued',
      providerEventId: null,
      attemptCount: 0,
      attemptId: null,
      attemptStartedAt: null,
      lastAttemptAt: null,
      nextAttemptAt: null,
      failureClass: null,
      failureCode: null,
      requeueReason: null,
      requeuedAt: null,
      requeuedBy: null,
      requeueAudit: [],
      createdAt,
      updatedAt: createdAt,
    };
    this.records.push(delivery);
    return cloneDelivery(delivery);
  }

  async findById(id: string): Promise<RenewalNoticeDelivery | null> {
    const record = this.records.find((candidate) => candidate.id === id);
    return record ? cloneDelivery(record) : null;
  }

  async findDue(input: {
    now: Date;
    limit: number;
  }): Promise<RenewalNoticeDelivery[]> {
    if (!Number.isInteger(input.limit) || input.limit <= 0) return [];
    return this.records
      .filter(
        (record) =>
          record.status === 'queued' ||
          (record.status === 'transient_failure' &&
            record.nextAttemptAt !== null &&
            record.nextAttemptAt.getTime() <= input.now.getTime()),
      )
      .sort((left, right) => {
        const createdAtDifference =
          left.createdAt.getTime() - right.createdAt.getTime();
        return createdAtDifference !== 0
          ? createdAtDifference
          : left.id.localeCompare(right.id);
      })
      .slice(0, input.limit)
      .map(cloneDelivery);
  }

  async claim(
    input: ClaimRenewalNoticeDeliveryInput,
  ): Promise<RenewalNoticeDelivery | null> {
    const record = this.records.find((candidate) => candidate.id === input.id);
    if (
      !record ||
      (record.status !== 'queued' &&
        !(
          record.status === 'transient_failure' &&
          record.nextAttemptAt !== null &&
          record.nextAttemptAt.getTime() <= input.startedAt.getTime()
        ))
    ) {
      return null;
    }

    Object.assign(record, {
      status: 'processing' as const,
      attemptCount: record.attemptCount + 1,
      attemptId: input.attemptId,
      attemptStartedAt: input.startedAt,
      lastAttemptAt: input.startedAt,
      nextAttemptAt: null,
      failureClass: null,
      failureCode: null,
      updatedAt: input.startedAt,
    });
    return cloneDelivery(record);
  }

  async markAccepted(input: {
    id: string;
    attemptId: string;
    providerEventId: string;
    completedAt: Date;
  }): Promise<RenewalNoticeDelivery> {
    return this.finishAttempt(input.id, input.attemptId, {
      status: 'accepted',
      providerEventId: input.providerEventId,
      nextAttemptAt: null,
      failureClass: null,
      failureCode: null,
      updatedAt: input.completedAt,
    });
  }

  async recordProviderOutcome(input: {
    providerEventId: string;
    deliveryId?: string | undefined;
    outcome: RenewalNoticeProviderOutcome;
    observedAt: Date;
  }): Promise<RecordRenewalNoticeProviderOutcomeResult> {
    const { providerEventId, deliveryId, outcome, observedAt } = input;
    const from: readonly RenewalNoticeDelivery['status'][] =
      outcome.kind === 'delivered' ? ['accepted'] : ['accepted', 'delivered'];
    const owner = this.records.find(
      (record) => record.providerEventId === providerEventId,
    );
    const record = owner ?? this.records.find((row) => row.id === deliveryId);
    if (!record) return 'unknown';
    if (owner) {
      if (!from.includes(owner.status)) return 'unchanged';
    } else {
      if (
        record.attemptCount === 0 ||
        this.records.some((row) =>
          row.requeueAudit.some(
            (entry) =>
              entry.priorProviderEventId === providerEventId ||
              entry.otherFailedProviderEventIds?.includes(providerEventId),
          ),
        )
      ) {
        return 'unchanged';
      }
      if (
        record.providerEventId !== null ||
        (outcome.kind === 'failed' &&
          (record.status === 'terminal_failure' ||
            record.status === 'transient_failure'))
      ) {
        const entry = record.requeueAudit.at(-1);
        if (entry && outcome.kind === 'failed') {
          entry.otherFailedProviderEventIds ??= [];
          entry.otherFailedProviderEventIds.push(providerEventId);
        }
        return 'unchanged';
      }
    }
    Object.assign(record, {
      status: outcome.kind === 'delivered' ? 'delivered' : 'terminal_failure',
      providerEventId,
      failureClass: outcome.kind === 'failed' ? outcome.failureClass : null,
      failureCode: outcome.kind === 'failed' ? outcome.failureCode : null,
      nextAttemptAt: null,
      updatedAt: observedAt,
    });
    return 'recorded';
  }

  markTransientFailure(
    input: MarkRenewalNoticeDeliveryFailureInput & { nextAttemptAt: Date },
  ): Promise<RenewalNoticeDelivery> {
    return this.markFailure('transient_failure', input, input.nextAttemptAt);
  }

  markTerminalFailure(
    input: MarkRenewalNoticeDeliveryFailureInput,
  ): Promise<RenewalNoticeDelivery> {
    return this.markFailure('terminal_failure', input, null);
  }

  markOutcomeUnknown(
    input: MarkRenewalNoticeDeliveryFailureInput,
  ): Promise<RenewalNoticeDelivery> {
    return this.markFailure('outcome_unknown', input, null);
  }

  async markStaleProcessingUnknown(input: {
    staleBefore: Date;
    observedAt: Date;
    limit: number;
  }): Promise<number> {
    if (!Number.isInteger(input.limit) || input.limit <= 0) return 0;
    const stale = this.records
      .filter(
        (record) =>
          record.status === 'processing' &&
          record.attemptStartedAt !== null &&
          record.attemptStartedAt.getTime() < input.staleBefore.getTime(),
      )
      .sort(
        (left, right) =>
          (left.attemptStartedAt?.getTime() ?? 0) -
          (right.attemptStartedAt?.getTime() ?? 0),
      )
      .slice(0, input.limit);

    for (const record of stale) {
      Object.assign(record, {
        status: 'outcome_unknown' as const,
        nextAttemptAt: null,
        failureClass: 'stale_processing_claim',
        failureCode: 'worker_outcome_unknown',
        updatedAt: input.observedAt,
      });
    }
    return stale.length;
  }

  async requeue(input: {
    id: string;
    expectedAttemptCount: number;
    reason: string;
    requeuedBy: string;
    requeuedAt: Date;
    confirmedNoSend: boolean;
  }): Promise<RenewalNoticeDelivery> {
    const record = this.records.find((candidate) => candidate.id === input.id);
    if (
      !record ||
      (record.status !== 'terminal_failure' &&
        record.status !== 'outcome_unknown')
    ) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice delivery is not eligible for requeue',
      );
    }
    if (record.attemptCount !== input.expectedAttemptCount) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice attempt changed since inspection; check the current attempt before requeue',
      );
    }
    if (record.status === 'outcome_unknown' && !input.confirmedNoSend) {
      throw new ApplicationError(
        'VALIDATION_ERROR',
        'Unknown delivery outcome requires confirmation that no send occurred',
      );
    }
    if (record.providerEventId !== null && input.confirmedNoSend) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice has a provider email ID, so it was sent; inspect that email before requeue',
      );
    }

    const priorStatus = record.status;
    record.requeueAudit.push({
      reason: input.reason,
      requeuedAt: input.requeuedAt.toISOString(),
      requeuedBy: input.requeuedBy,
      confirmedNoSend: input.confirmedNoSend,
      priorStatus,
      priorAttemptCount: record.attemptCount,
      priorProviderEventId: record.providerEventId,
    });
    Object.assign(record, {
      status: 'queued' as const,
      providerEventId: null,
      nextAttemptAt: null,
      failureClass: null,
      failureCode: null,
      requeueReason: input.reason,
      requeuedAt: input.requeuedAt,
      requeuedBy: input.requeuedBy,
      updatedAt: input.requeuedAt,
    });
    return cloneDelivery(record);
  }

  private async markFailure(
    status: 'transient_failure' | 'terminal_failure' | 'outcome_unknown',
    input: MarkRenewalNoticeDeliveryFailureInput,
    nextAttemptAt: Date | null,
  ): Promise<RenewalNoticeDelivery> {
    return this.finishAttempt(input.id, input.attemptId, {
      status,
      nextAttemptAt,
      failureClass: input.failureClass,
      failureCode: input.failureCode,
      updatedAt: input.failedAt,
    });
  }

  private finishAttempt(
    id: string,
    attemptId: string,
    values: Partial<RenewalNoticeDelivery>,
  ): RenewalNoticeDelivery {
    const record = this.records.find(
      (candidate) => candidate.id === id && candidate.attemptId === attemptId,
    );
    if (record?.status === 'processing') Object.assign(record, values);
    else if (
      !record ||
      record.providerEventId === null ||
      (record.status !== 'delivered' && record.status !== 'terminal_failure')
    ) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice delivery is not owned by this attempt',
      );
    }
    return cloneDelivery(record);
  }
}
