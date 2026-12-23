import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  not,
  notExists,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from 'drizzle-orm';
import { renewalNoticeDeliveries } from '@/db/schema';
import type { DrizzleDb } from '@/src/adapters/shared/database-types';
import { ApplicationError } from '@/src/application/errors';
import type {
  ClaimRenewalNoticeDeliveryInput,
  MarkRenewalNoticeDeliveryFailureInput,
  RecordRenewalNoticeProviderOutcomeResult,
  RenewalNoticeDeliveryRepository,
  RenewalNoticeProviderOutcome,
} from '@/src/application/ports/repositories';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import { assertValidRenewalNoticeDeliveryPayload } from '@/src/application/shared/transactional-email-payload';
import type {
  NewRenewalNoticeDelivery,
  RenewalNoticeDelivery,
} from '@/src/domain/entities';
import { isValidRenewalNoticeDeliveryKeyShape } from '@/src/domain/entities';

type DeliveryRow = typeof renewalNoticeDeliveries.$inferSelect;

function toDelivery(row: DeliveryRow): RenewalNoticeDelivery {
  const { stripeSubscriptionId, ...vendorNeutralRow } = row;
  return {
    ...vendorNeutralRow,
    externalSubscriptionId: stripeSubscriptionId,
  };
}

function datesMatch(left: Date | null, right: Date | null): boolean {
  if (left === null || right === null) return left === right;
  return left.getTime() === right.getTime();
}

function immutableFieldsMatch(
  row: DeliveryRow,
  input: NewRenewalNoticeDelivery,
): boolean {
  return (
    row.noticeKind === input.noticeKind &&
    row.consentRecordId === input.consentRecordId &&
    row.stripeSubscriptionId === input.externalSubscriptionId &&
    datesMatch(row.applicableAt, input.applicableAt) &&
    row.disclosureVersion === input.disclosureVersion &&
    row.destination === input.destination &&
    row.payloadSnapshot === input.payloadSnapshot &&
    row.payloadHash === input.payloadHash
  );
}

function assertValidKeyShape(input: NewRenewalNoticeDelivery): void {
  if (!isValidRenewalNoticeDeliveryKeyShape(input)) {
    throw new ApplicationError(
      'VALIDATION_ERROR',
      'Renewal notice delivery does not match its notice-kind key shape',
    );
  }
}

export class DrizzleRenewalNoticeDeliveryRepository
  implements RenewalNoticeDeliveryRepository
{
  constructor(
    private readonly db: DrizzleDb,
    private readonly hasher: Sha256Hasher,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async saveQueued(
    input: NewRenewalNoticeDelivery,
  ): Promise<RenewalNoticeDelivery> {
    assertValidRenewalNoticeDeliveryPayload(input, this.hasher);
    assertValidKeyShape(input);
    const { externalSubscriptionId, ...vendorNeutralInput } = input;
    const queuedAt = this.now();
    const [inserted] = await this.db
      .insert(renewalNoticeDeliveries)
      .values({
        ...vendorNeutralInput,
        stripeSubscriptionId: externalSubscriptionId,
        status: 'queued',
        createdAt: queuedAt,
        updatedAt: queuedAt,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted) return toDelivery(inserted);

    const existing = await this.findConflictRow(input);
    if (!existing) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Renewal notice delivery disappeared after conflict',
      );
    }
    if (!immutableFieldsMatch(existing, input)) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice delivery identity is bound to another payload',
      );
    }
    return toDelivery(existing);
  }

  async findById(id: string): Promise<RenewalNoticeDelivery | null> {
    const row = await this.db.query.renewalNoticeDeliveries.findFirst({
      where: eq(renewalNoticeDeliveries.id, id),
    });
    return row ? toDelivery(row) : null;
  }

  async findDue(input: {
    now: Date;
    limit: number;
  }): Promise<RenewalNoticeDelivery[]> {
    if (!Number.isInteger(input.limit) || input.limit <= 0) return [];
    const rows = await this.db
      .select()
      .from(renewalNoticeDeliveries)
      .where(
        or(
          eq(renewalNoticeDeliveries.status, 'queued'),
          and(
            eq(renewalNoticeDeliveries.status, 'transient_failure'),
            lte(renewalNoticeDeliveries.nextAttemptAt, input.now),
          ),
        ),
      )
      .orderBy(
        asc(renewalNoticeDeliveries.createdAt),
        asc(renewalNoticeDeliveries.id),
      )
      .limit(input.limit);
    return rows.map(toDelivery);
  }

  async claim(
    input: ClaimRenewalNoticeDeliveryInput,
  ): Promise<RenewalNoticeDelivery | null> {
    const [row] = await this.db
      .update(renewalNoticeDeliveries)
      .set({
        status: 'processing',
        attemptCount: sql`${renewalNoticeDeliveries.attemptCount} + 1`,
        attemptId: input.attemptId,
        attemptStartedAt: input.startedAt,
        lastAttemptAt: input.startedAt,
        nextAttemptAt: null,
        failureClass: null,
        failureCode: null,
        updatedAt: input.startedAt,
      })
      .where(
        and(
          eq(renewalNoticeDeliveries.id, input.id),
          or(
            eq(renewalNoticeDeliveries.status, 'queued'),
            and(
              eq(renewalNoticeDeliveries.status, 'transient_failure'),
              lte(renewalNoticeDeliveries.nextAttemptAt, input.startedAt),
            ),
          ),
        ),
      )
      .returning();
    return row ? toDelivery(row) : null;
  }

  markAccepted(input: {
    id: string;
    attemptId: string;
    providerEventId: string;
    completedAt: Date;
  }): Promise<RenewalNoticeDelivery> {
    return this.updateOwnedClaim(input.id, input.attemptId, {
      status: 'accepted',
      providerEventId: input.providerEventId,
      nextAttemptAt: null,
      failureClass: null,
      failureCode: null,
      updatedAt: input.completedAt,
    });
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
    const staleBefore = sql.param(
      input.staleBefore,
      renewalNoticeDeliveries.attemptStartedAt,
    );
    const observedAt = sql.param(
      input.observedAt,
      renewalNoticeDeliveries.updatedAt,
    );
    const updated = await this.db.execute<{ id: string }>(sql`
      WITH candidates AS (
        SELECT ${renewalNoticeDeliveries.id} AS id
        FROM ${renewalNoticeDeliveries}
        WHERE ${renewalNoticeDeliveries.status} = 'processing'
          AND ${renewalNoticeDeliveries.attemptStartedAt} < ${staleBefore}
        ORDER BY
          ${renewalNoticeDeliveries.attemptStartedAt},
          ${renewalNoticeDeliveries.id}
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE ${renewalNoticeDeliveries}
      SET
        status = 'outcome_unknown',
        next_attempt_at = NULL,
        failure_class = 'stale_processing_claim',
        failure_code = 'worker_outcome_unknown',
        updated_at = ${observedAt}
      FROM candidates
      WHERE ${renewalNoticeDeliveries.id} = candidates.id
        AND ${renewalNoticeDeliveries.status} = 'processing'
        AND ${renewalNoticeDeliveries.attemptStartedAt} < ${staleBefore}
      RETURNING ${renewalNoticeDeliveries.id} AS id
    `);
    return updated.length;
  }

  async requeue(input: {
    id: string;
    expectedAttemptCount: number;
    reason: string;
    requeuedBy: string;
    requeuedAt: Date;
    confirmedNoSend: boolean;
  }): Promise<RenewalNoticeDelivery> {
    const existing = await this.findById(input.id);
    if (
      !existing ||
      (existing.status !== 'terminal_failure' &&
        existing.status !== 'outcome_unknown')
    ) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice delivery is not eligible for requeue',
      );
    }
    if (existing.attemptCount !== input.expectedAttemptCount) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice attempt changed since inspection; check the current attempt before requeue',
      );
    }
    if (existing.status === 'outcome_unknown' && !input.confirmedNoSend) {
      throw new ApplicationError(
        'VALIDATION_ERROR',
        'Unknown delivery outcome requires confirmation that no send occurred',
      );
    }
    if (existing.providerEventId !== null && input.confirmedNoSend) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice has a provider email ID, so it was sent; inspect that email before requeue',
      );
    }

    const [row] = await this.db
      .update(renewalNoticeDeliveries)
      .set({
        status: 'queued',
        providerEventId: null,
        nextAttemptAt: null,
        failureClass: null,
        failureCode: null,
        requeueReason: input.reason,
        requeuedAt: input.requeuedAt,
        requeuedBy: input.requeuedBy,
        requeueAudit: [
          ...existing.requeueAudit,
          {
            reason: input.reason,
            requeuedAt: input.requeuedAt.toISOString(),
            requeuedBy: input.requeuedBy,
            confirmedNoSend: input.confirmedNoSend,
            priorStatus: existing.status,
            priorAttemptCount: existing.attemptCount,
            priorProviderEventId: existing.providerEventId,
          },
        ],
        updatedAt: input.requeuedAt,
      })
      .where(
        and(
          eq(renewalNoticeDeliveries.id, input.id),
          eq(renewalNoticeDeliveries.status, existing.status),
          // Another retry can return to the same quarantine status. Its new
          // attempt needs fresh confirmation and must keep its newer audit.
          eq(renewalNoticeDeliveries.attemptCount, input.expectedAttemptCount),
          // Reports can return it there too, with an email ID the audit entry
          // above does not have.
          sql`${renewalNoticeDeliveries.providerEventId} is not distinct from ${existing.providerEventId}`,
          // A second failure can add evidence without changing the status,
          // attempt or first email ID. Never overwrite it with a stale copy.
          eq(renewalNoticeDeliveries.requeueAudit, existing.requeueAudit),
        ),
      )
      .returning();
    if (!row) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice delivery changed before requeue',
      );
    }
    return toDelivery(row);
  }

  async recordProviderOutcome(input: {
    providerEventId: string;
    deliveryId?: string | undefined;
    outcome: RenewalNoticeProviderOutcome;
    observedAt: Date;
  }): Promise<RecordRenewalNoticeProviderOutcomeResult> {
    const { providerEventId, deliveryId, outcome, observedAt } = input;
    const {
      status,
      requeueAudit,
      providerEventId: storedId,
    } = renewalNoticeDeliveries;
    const hasEmailId = eq(storedId, providerEventId);
    const isTagged =
      deliveryId === undefined
        ? undefined
        : eq(renewalNoticeDeliveries.id, deliveryId);
    const audited = sql`(
      ${requeueAudit} @> ${JSON.stringify([{ priorProviderEventId: providerEventId }])}::jsonb
      or ${requeueAudit} @> ${JSON.stringify([{ otherFailedProviderEventIds: [providerEventId] }])}::jsonb
    )`;
    // Two emails can exist after a wrong no-send confirmation. If another
    // email settled the row, or the latest request was refused, keep that
    // outcome and any scheduled retry. Remember this failure so neither a
    // late delivery nor an idempotent replay can count that email as sent.
    const otherFailure =
      outcome.kind === 'failed' && isTagged
        ? and(
            sql`${storedId} is distinct from ${providerEventId}`,
            or(
              isNotNull(storedId),
              inArray(status, ['terminal_failure', 'transient_failure']),
            ),
          )
        : undefined;
    const settle = (column: SQLWrapper, value: string | null | SQLWrapper) =>
      otherFailure
        ? sql`case when ${otherFailure} then ${column} else ${value} end`
        : sql`${value}`;

    // A known email ID outranks a conflicting tag. The subquery sees the
    // statement's snapshot. Recheck the row's own audit too, since another
    // report or requeue may have committed while we waited for the row.
    const byTag =
      isTagged &&
      and(
        isTagged,
        gt(renewalNoticeDeliveries.attemptCount, 0),
        not(audited),
        notExists(
          this.db
            .select({ id: renewalNoticeDeliveries.id })
            .from(renewalNoticeDeliveries)
            .where(or(hasEmailId, audited)),
        ),
        or(
          and(
            isNull(storedId),
            outcome.kind === 'delivered'
              ? undefined
              : inArray(status, ['queued', 'processing', 'outcome_unknown']),
          ),
          otherFailure &&
            and(otherFailure, sql`jsonb_array_length(${requeueAudit}) > 0`),
        ),
      );

    // DEBT-414 F21: both ways to match are in one statement. Dispatch can
    // store the email ID at any moment: between a look by ID and a look by
    // tag, it would leave the report matching neither. In one, Postgres waits
    // for dispatch's uncommitted write and checks the row again.
    const updated = await this.db
      .update(renewalNoticeDeliveries)
      .set({
        status: settle(
          status,
          outcome.kind === 'delivered' ? 'delivered' : 'terminal_failure',
        ),
        providerEventId: settle(storedId, providerEventId),
        failureClass: settle(
          renewalNoticeDeliveries.failureClass,
          outcome.kind === 'failed' ? outcome.failureClass : null,
        ),
        failureCode: settle(
          renewalNoticeDeliveries.failureCode,
          outcome.kind === 'failed' ? outcome.failureCode : null,
        ),
        nextAttemptAt: settle(renewalNoticeDeliveries.nextAttemptAt, null),
        updatedAt: settle(
          renewalNoticeDeliveries.updatedAt,
          sql.param(observedAt, renewalNoticeDeliveries.updatedAt),
        ),
        requeueAudit: otherFailure
          ? sql`case when ${otherFailure} then jsonb_set(
              ${requeueAudit}, '{-1,otherFailedProviderEventIds}',
              coalesce(${requeueAudit} -> -1 -> 'otherFailedProviderEventIds', '[]'::jsonb)
                || ${JSON.stringify([providerEventId])}::jsonb
            ) else ${requeueAudit} end`
          : undefined,
      })
      .where(
        or(
          and(
            hasEmailId,
            outcome.kind === 'delivered'
              ? eq(status, 'accepted')
              : inArray(status, ['accepted', 'delivered']),
          ),
          byTag,
        ),
      )
      .returning({ storedId });
    if (updated.length > 0) {
      return updated.some((row) => row.storedId === providerEventId)
        ? 'recorded'
        : 'unchanged';
    }

    const [existing] = await this.db
      .select({ id: renewalNoticeDeliveries.id })
      .from(renewalNoticeDeliveries)
      .where(or(hasEmailId, isTagged))
      .limit(1);
    return existing ? 'unchanged' : 'unknown';
  }

  private markFailure(
    status: 'transient_failure' | 'terminal_failure' | 'outcome_unknown',
    input: MarkRenewalNoticeDeliveryFailureInput,
    nextAttemptAt: Date | null,
  ): Promise<RenewalNoticeDelivery> {
    return this.updateOwnedClaim(input.id, input.attemptId, {
      status,
      nextAttemptAt,
      failureClass: input.failureClass,
      failureCode: input.failureCode,
      updatedAt: input.failedAt,
    });
  }

  private async updateOwnedClaim(
    id: string,
    attemptId: string,
    values: Partial<typeof renewalNoticeDeliveries.$inferInsert>,
  ): Promise<RenewalNoticeDelivery> {
    const [row] = await this.db
      .update(renewalNoticeDeliveries)
      .set(values)
      .where(
        and(
          eq(renewalNoticeDeliveries.id, id),
          eq(renewalNoticeDeliveries.status, 'processing'),
          eq(renewalNoticeDeliveries.attemptId, attemptId),
        ),
      )
      .returning();
    if (row) return toDelivery(row);

    // DEBT-414 F21: a report can settle the notice before its send returns.
    const [reported] = await this.db
      .select()
      .from(renewalNoticeDeliveries)
      .where(
        and(
          eq(renewalNoticeDeliveries.id, id),
          eq(renewalNoticeDeliveries.attemptId, attemptId),
          isNotNull(renewalNoticeDeliveries.providerEventId),
          inArray(renewalNoticeDeliveries.status, [
            'delivered',
            'terminal_failure',
          ]),
        ),
      )
      .limit(1);
    if (!reported) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal notice delivery is not owned by this attempt',
      );
    }
    return toDelivery(reported);
  }

  private async findConflictRow(
    input: NewRenewalNoticeDelivery,
  ): Promise<DeliveryRow | undefined> {
    let identity: SQL | undefined;
    if (input.noticeKind === 'acknowledgment') {
      if (!input.consentRecordId) {
        throw new ApplicationError(
          'VALIDATION_ERROR',
          'Acknowledgment delivery requires a consent record ID',
        );
      }
      identity = and(
        eq(renewalNoticeDeliveries.noticeKind, 'acknowledgment'),
        eq(renewalNoticeDeliveries.consentRecordId, input.consentRecordId),
        eq(renewalNoticeDeliveries.destination, input.destination),
      );
    } else {
      if (!input.externalSubscriptionId || !input.applicableAt) {
        throw new ApplicationError(
          'VALIDATION_ERROR',
          'Scheduled delivery requires a subscription and applicable date',
        );
      }
      identity = and(
        eq(renewalNoticeDeliveries.noticeKind, input.noticeKind),
        eq(
          renewalNoticeDeliveries.stripeSubscriptionId,
          input.externalSubscriptionId,
        ),
        eq(renewalNoticeDeliveries.applicableAt, input.applicableAt),
        eq(renewalNoticeDeliveries.disclosureVersion, input.disclosureVersion),
        eq(renewalNoticeDeliveries.destination, input.destination),
      );
    }
    const exactId = await this.db.query.renewalNoticeDeliveries.findFirst({
      where: eq(renewalNoticeDeliveries.id, input.id),
    });
    if (exactId) return exactId;

    return this.db.query.renewalNoticeDeliveries.findFirst({
      where: or(
        eq(
          renewalNoticeDeliveries.providerIdempotencyKey,
          input.providerIdempotencyKey,
        ),
        identity,
      ),
      orderBy: [
        asc(renewalNoticeDeliveries.createdAt),
        asc(renewalNoticeDeliveries.id),
      ],
    });
  }
}
