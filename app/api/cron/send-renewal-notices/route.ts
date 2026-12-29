import { createContainer } from '@/lib/container';
import {
  ANNUAL_RENEWAL_NOTICE_VERSION,
  CANCELLATION_METHOD,
  MONTHLY_ANNIVERSARY_NOTICE_VERSION,
  PRICING_DATA,
} from '@/lib/pricing-data';
import { countCheckoutConsentGaps } from '@/src/adapters/jobs/checkout-consent-watch';
import { clerkBackendCallUsageRollUps } from '@/src/adapters/jobs/clerk-backend-call-usage';
import { operationalAlertDrillCycles } from '@/src/adapters/jobs/operational-alert-drill';
import {
  listActiveMonthlySubscriptions,
  listAnniversaryReminders,
  listAnnualRenewalsPastNoticeDeadline,
  listAnnualSubscriptionsDue,
  SEND_RENEWAL_NOTICES_DEFAULT_DISPATCH_LIMIT,
  SEND_RENEWAL_NOTICES_DEFAULT_SUBSCRIPTION_LIMIT,
  SEND_RENEWAL_NOTICES_MONITOR,
  sendDueRenewalNotices,
} from '@/src/adapters/jobs/send-due-renewal-notices';
import { CLERK_BACKEND_CALL_USAGE_BUCKETS } from '@/src/adapters/shared/clerk-backend-call-keys';
import { withCronMonitor } from '@/src/adapters/shared/cron-monitor';
import { createRenewalNoticeCronHandler } from './route-handler';

// Next.js requires route-segment configuration to be a statically analyzable literal.
export const maxDuration = 300;

type CronContainerResolver = () => ReturnType<typeof createContainer>;

export function createSendRenewalNoticesCronHandler(
  resolveContainer: CronContainerResolver = createContainer,
) {
  return createRenewalNoticeCronHandler(() => {
    const container = resolveContainer();
    return {
      cronSecret: container.env.CRON_SECRET,
      logger: container.logger,
      createRateLimiter: container.createRateLimiter,
      monitor: (run) => withCronMonitor(SEND_RENEWAL_NOTICES_MONITOR, run),
      run: () =>
        sendDueRenewalNotices(
          {
            subscriptionLimit: SEND_RENEWAL_NOTICES_DEFAULT_SUBSCRIPTION_LIMIT,
            dispatchLimit: SEND_RENEWAL_NOTICES_DEFAULT_DISPATCH_LIMIT,
          },
          {
            now: container.now,
            monotonicNow: () => performance.now(),
            logger: container.logger,
            alerts: container.createOperationalAlerts(),
            alertDrillCycles: operationalAlertDrillCycles({ db: container.db }),
            scheduledWorkflows: container.createScheduledWorkflows(),
            previewLogin: {
              origin: container.env.PREVIEW_LOGIN_CHECK_ORIGIN,
              reader: container.createSignedOutReader(),
            },
            clerkBackendCallUsage: clerkBackendCallUsageRollUps({
              db: container.db,
              buckets: CLERK_BACKEND_CALL_USAGE_BUCKETS,
            }),
            reconcileRuns: container.createStripeReconcileRunRepository(),
            annualPlan: {
              planName: PRICING_DATA.annual.name,
              amountCents: PRICING_DATA.annual.amountCents,
              currency: PRICING_DATA.annual.currency,
              frequency: PRICING_DATA.annual.frequency,
              disclosureVersion: ANNUAL_RENEWAL_NOTICE_VERSION,
              cancellationMethod: CANCELLATION_METHOD,
            },
            monthlyPlan: {
              planName: PRICING_DATA.monthly.name,
              amountCents: PRICING_DATA.monthly.amountCents,
              currency: PRICING_DATA.monthly.currency,
              frequency: PRICING_DATA.monthly.frequency,
              disclosureVersion: MONTHLY_ANNIVERSARY_NOTICE_VERSION,
              cancellationMethod: CANCELLATION_METHOD,
            },
            sendDueRenewalNotices:
              container.createSendDueRenewalNoticesUseCase(),
            pruneExpiredTrialPaymentMethodSetups: (input) =>
              container
                .createTrialPaymentMethodSetupOperationRepository()
                .pruneExpired(input),
            renewalQueries: {
              countCheckoutConsentGaps: (input) =>
                countCheckoutConsentGaps(input, { db: container.db }),
              listDue: (input) =>
                listAnnualSubscriptionsDue(input, {
                  db: container.db,
                  annualPriceId:
                    container.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL,
                }),
              listPastNoticeDeadline: (input) =>
                listAnnualRenewalsPastNoticeDeadline(input, {
                  db: container.db,
                  annualPriceId:
                    container.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL,
                }),
              listActiveMonthly: (input) =>
                listActiveMonthlySubscriptions(input, {
                  db: container.db,
                  monthlyPriceId:
                    container.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY,
                }),
              listAnniversaryReminders: (input) =>
                listAnniversaryReminders(input, { db: container.db }),
            },
          },
        ),
    };
  });
}

const handleCronRequest = createSendRenewalNoticesCronHandler();

export async function GET(req: Request) {
  return handleCronRequest(req);
}

export async function POST(req: Request) {
  return handleCronRequest(req);
}
