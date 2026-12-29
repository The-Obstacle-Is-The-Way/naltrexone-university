import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from 'drizzle-orm';
import { renewalConsentRecords } from '@/db/schema';
import type { DrizzleDb } from '@/src/adapters/shared/database-types';
import { immutableEvidenceMatches } from '@/src/adapters/shared/renewal-consent-evidence';
import { ApplicationError } from '@/src/application/errors';
import type {
  RenewalConsentRecordRepository,
  RenewalConsentSourceLookup,
  TrialCheckoutConsentQuery,
} from '@/src/application/ports/repositories';
import type {
  NewRenewalConsentRecord,
  RenewalConsentRecord,
} from '@/src/domain/entities';
import { computeTerminationRetentionFloor } from '@/src/domain/value-objects';

type ConsentRow = typeof renewalConsentRecords.$inferSelect;

function toRecord(row: ConsentRow): RenewalConsentRecord {
  if (
    (row.plan !== 'monthly' && row.plan !== 'annual') ||
    row.currency !== 'usd' ||
    (row.frequency !== 'month' && row.frequency !== 'year')
  ) {
    throw new ApplicationError('INTERNAL_ERROR', 'Invalid renewal consent row');
  }

  const { stripeCustomerId, stripeSubscriptionId, ...vendorNeutralRow } = row;
  return {
    ...vendorNeutralRow,
    externalCustomerId: stripeCustomerId,
    externalSubscriptionId: stripeSubscriptionId,
    plan: row.plan,
    currency: row.currency,
    frequency: row.frequency,
  };
}

export class DrizzleRenewalConsentRecordRepository
  implements RenewalConsentRecordRepository
{
  constructor(
    private readonly db: DrizzleDb,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async save(input: NewRenewalConsentRecord): Promise<RenewalConsentRecord> {
    const {
      externalCustomerId,
      externalSubscriptionId,
      ...vendorNeutralInput
    } = input;
    const [inserted] = await this.db
      .insert(renewalConsentRecords)
      .values({
        ...vendorNeutralInput,
        stripeCustomerId: externalCustomerId,
        stripeSubscriptionId: externalSubscriptionId,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted) return toRecord(inserted);

    let source: RenewalConsentSourceLookup;
    if (input.checkoutSessionId) {
      source = { checkoutSessionId: input.checkoutSessionId };
    } else if (input.setupSessionId) {
      source = { setupSessionId: input.setupSessionId };
    } else if (input.applicationSourceId) {
      source = { applicationSourceId: input.applicationSourceId };
    } else {
      throw new ApplicationError(
        'VALIDATION_ERROR',
        'Renewal consent requires a source identity',
      );
    }
    const existing = await this.findRowBySource(source);
    if (!existing) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Renewal consent disappeared after source conflict',
      );
    }
    const record = toRecord(existing);
    if (!immutableEvidenceMatches(record, input)) {
      throw new ApplicationError(
        'CONFLICT',
        'Renewal consent source is already bound to different evidence',
      );
    }
    return record;
  }

  async findById(id: string): Promise<RenewalConsentRecord | null> {
    const row = await this.db.query.renewalConsentRecords.findFirst({
      where: eq(renewalConsentRecords.id, id),
    });
    return row ? toRecord(row) : null;
  }

  async findBySource(
    source: RenewalConsentSourceLookup,
  ): Promise<RenewalConsentRecord | null> {
    const row = await this.findRowBySource(source);
    return row ? toRecord(row) : null;
  }

  async hasTrialCheckoutConsent(
    input: TrialCheckoutConsentQuery,
  ): Promise<boolean> {
    const row = await this.db.query.renewalConsentRecords.findFirst({
      columns: { id: true },
      where: and(
        eq(
          renewalConsentRecords.stripeSubscriptionId,
          input.externalSubscriptionId,
        ),
        eq(renewalConsentRecords.consentSource, 'stripe_checkout'),
        eq(renewalConsentRecords.userId, input.userId),
        eq(renewalConsentRecords.plan, input.plan),
        eq(renewalConsentRecords.trialEndsAt, input.trialEndsAt),
      ),
    });
    return row !== undefined;
  }

  async markSubscriptionTerminated(input: {
    externalSubscriptionId: string;
    terminatedAt: Date;
  }): Promise<number> {
    const terminationFloor = computeTerminationRetentionFloor(
      input.terminatedAt,
    ).toISOString();
    const updated = await this.db
      .update(renewalConsentRecords)
      .set({
        subscriptionTerminatedAt: input.terminatedAt,
        retainUntil: sql`GREATEST(${renewalConsentRecords.retainUntil}, ${terminationFloor}::timestamptz)`,
        updatedAt: this.now(),
      })
      .where(
        and(
          eq(
            renewalConsentRecords.stripeSubscriptionId,
            input.externalSubscriptionId,
          ),
          isNull(renewalConsentRecords.subscriptionTerminatedAt),
        ),
      )
      .returning({ id: renewalConsentRecords.id });
    return updated.length;
  }

  async pruneExpired(input: { before: Date; limit: number }): Promise<number> {
    if (!Number.isInteger(input.limit) || input.limit <= 0) return 0;

    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: renewalConsentRecords.id })
        .from(renewalConsentRecords)
        .where(
          and(
            isNotNull(renewalConsentRecords.subscriptionTerminatedAt),
            lte(renewalConsentRecords.retainUntil, input.before),
          ),
        )
        .orderBy(asc(renewalConsentRecords.retainUntil))
        .limit(input.limit);
      if (rows.length === 0) return 0;

      const deleted = await tx
        .delete(renewalConsentRecords)
        .where(
          and(
            inArray(
              renewalConsentRecords.id,
              rows.map((row) => row.id),
            ),
            isNotNull(renewalConsentRecords.subscriptionTerminatedAt),
            lte(renewalConsentRecords.retainUntil, input.before),
          ),
        )
        .returning({ id: renewalConsentRecords.id });
      return deleted.length;
    });
  }

  private findRowBySource(
    source: RenewalConsentSourceLookup,
  ): Promise<ConsentRow | undefined> {
    return this.db.query.renewalConsentRecords.findFirst({
      where:
        'checkoutSessionId' in source
          ? eq(
              renewalConsentRecords.checkoutSessionId,
              source.checkoutSessionId,
            )
          : 'setupSessionId' in source
            ? eq(renewalConsentRecords.setupSessionId, source.setupSessionId)
            : eq(
                renewalConsentRecords.applicationSourceId,
                source.applicationSourceId,
              ),
    });
  }
}
