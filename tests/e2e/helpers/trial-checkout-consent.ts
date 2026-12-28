import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '@/db/schema';
import { DrizzleRenewalConsentRecordRepository } from '@/src/adapters/repositories/drizzle-renewal-consent-record-repository';
import { createTestTrialCheckoutConsent } from '@/src/application/test-helpers/trial-checkout-consent';
import { connectE2EDatabase } from './e2e-database-target';

function connect() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required.');
  const sql = connectE2EDatabase(databaseUrl);
  return { sql, db: drizzle(sql, { schema }) };
}

/**
 * DEBT-414 F19b: a card is added only to a trial whose checkout consent, with
 * the same end, is on record. A test that switches the shared user to a trial
 * without checkout seeds that record, and deletes it afterwards.
 */
export async function seedE2ETrialCheckoutConsent(input: {
  userId: string;
  stripeSubscriptionId: string;
  trialEndsAt: Date;
}): Promise<string> {
  const { sql, db } = connect();
  try {
    const { id } = await new DrizzleRenewalConsentRecordRepository(db).save(
      createTestTrialCheckoutConsent({
        userId: input.userId,
        externalCustomerId: 'cus_e2e_seeded_consent',
        externalSubscriptionId: input.stripeSubscriptionId,
        trialEndsAt: input.trialEndsAt,
        acceptedAt: new Date(),
      }),
    );
    return id;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function deleteE2ETrialCheckoutConsent(id: string): Promise<void> {
  const { sql, db } = connect();
  try {
    await db
      .delete(schema.renewalConsentRecords)
      .where(eq(schema.renewalConsentRecords.id, id));
  } finally {
    await sql.end({ timeout: 5 });
  }
}
