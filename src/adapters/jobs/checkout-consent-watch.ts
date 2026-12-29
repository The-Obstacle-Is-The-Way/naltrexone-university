import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  renewalConsentRecords,
  renewalNoticeDeliveries,
  stripeSubscriptions,
} from '@/db/schema';
import type { DrizzleDb } from '@/src/adapters/shared/database-types';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import { ApplicationError } from '@/src/application/errors';
import type { Logger, OperationalAlerts } from '@/src/application/ports';
import { MS_PER_SECOND } from '@/src/domain/services';

const CHECKOUT_DELIVERY_GRACE_MS = 60 * 60 * MS_PER_SECOND;

type CheckWindow = { now: Date; startedBy: Date };
type CheckoutConsentGaps = {
  missingConsents: number;
  missingAcknowledgments: number;
};
export type CheckoutConsentWatchOutcome = CheckoutConsentGaps | 'unreadable';
export type CountCheckoutConsentGaps = (
  input: CheckWindow,
) => Promise<CheckoutConsentGaps>;

// DEBT-552: a subscription may arrive by another route, without a webhook.
// Read both counts in one snapshot. A retained agreement can lose its user
// reference and an acknowledgment can have gone to an earlier address.
export async function countCheckoutConsentGaps(
  { now, startedBy }: CheckWindow,
  { db }: { db: DrizzleDb },
): Promise<CheckoutConsentGaps> {
  const subscription = stripeSubscriptions.stripeSubscriptionId;
  const consent = renewalConsentRecords.id;
  const delivery = renewalNoticeDeliveries.id;
  const [counts] = await db
    .select({
      missingConsents:
        sql`count(distinct ${subscription}) filter (where ${consent} is null)`.mapWith(
          Number,
        ),
      missingAcknowledgments:
        sql`count(distinct ${subscription}) filter (where ${consent} is not null and ${delivery} is null)`.mapWith(
          Number,
        ),
    })
    .from(stripeSubscriptions)
    .leftJoin(
      renewalConsentRecords,
      and(
        eq(renewalConsentRecords.stripeSubscriptionId, subscription),
        eq(renewalConsentRecords.consentSource, 'stripe_checkout'),
        eq(renewalConsentRecords.consentKind, 'initial_offer'),
      ),
    )
    .leftJoin(
      renewalNoticeDeliveries,
      and(
        eq(renewalNoticeDeliveries.consentRecordId, consent),
        eq(renewalNoticeDeliveries.noticeKind, 'acknowledgment'),
      ),
    )
    .where(
      and(
        inArray(stripeSubscriptions.status, [
          'active',
          'trialing',
          'past_due',
          'paused',
          'unpaid',
        ]),
        gt(stripeSubscriptions.currentPeriodEnd, now),
        // A returning buyer reuses the row. Only legacy null starts rely on
        // creation time. Every routine observation can move updated_at.
        or(
          lte(stripeSubscriptions.startedAt, startedBy),
          and(
            isNull(stripeSubscriptions.startedAt),
            lte(stripeSubscriptions.createdAt, startedBy),
          ),
        ),
      ),
    );
  if (!counts)
    throw new ApplicationError(
      'INTERNAL_ERROR',
      'Missing Checkout consent counts',
    );
  return counts;
}

export async function checkCheckoutConsent(deps: {
  now: Date;
  countGaps: CountCheckoutConsentGaps;
  logger: Pick<Logger, 'info' | 'error'>;
  alerts: OperationalAlerts;
}): Promise<CheckoutConsentWatchOutcome> {
  let result: CheckoutConsentGaps;
  try {
    result = await deps.countGaps({
      now: deps.now,
      startedBy: new Date(deps.now.getTime() - CHECKOUT_DELIVERY_GRACE_MS),
    });
  } catch (error) {
    deps.logger.error(
      { error: projectSafeErrorDiagnostics(error) },
      'Checkout consent check failed',
    );
    await deps.alerts.raise({
      kind: 'checkout_consent_check_failed',
      count: 1,
    });
    return 'unreadable';
  }
  const { missingConsents, missingAcknowledgments } = result;
  if (missingConsents > 0) {
    deps.logger.error(
      { count: missingConsents },
      'Initial Checkout consent missing',
    );
    await deps.alerts.raise({
      kind: 'checkout_consent_missing',
      count: missingConsents,
    });
  }
  if (missingAcknowledgments > 0) {
    deps.logger.error(
      { count: missingAcknowledgments },
      'Checkout acknowledgment missing',
    );
    await deps.alerts.raise({
      kind: 'checkout_acknowledgment_missing',
      count: missingAcknowledgments,
    });
  }
  deps.logger.info(result, 'Checkout consent check completed');
  return result;
}
