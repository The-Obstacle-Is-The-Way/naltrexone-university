import { vi } from 'vitest';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakeStripeReconcileRunRepository,
} from '@/src/application/test-helpers/fakes';
import type { SendDueRenewalNoticesResult } from '@/src/application/use-cases';
import {
  OPERATIONAL_ALERT_WATCHER_WORKFLOW,
  PRODUCTION_RELEASE_WATCH_WORKFLOW,
  SCHEDULED_WATCHES,
  type ScheduledWorkflowsStatus,
  UPSTREAM_ADVISORY_WATCH_WORKFLOW,
} from '../scheduled-checks';
import type { SendDueRenewalNoticesJobDeps } from '../send-due-renewal-notices';

// The renewal job's dependencies, each answering as on a quiet day: the
// notices due, the drill already sent this cycle, and every check passing.
// Tests change only the dependency they are about.
export const now = new Date('2026-08-07T12:00:00.000Z');

type AnnualRenewals = SendDueRenewalNoticesJobDeps['renewalQueries'];

export const PREVIEW_ORIGIN =
  'https://naltrexone-university-git-dev-team-slug.vercel.app';
const VERCEL_LOGIN = {
  status: 302,
  location: 'https://vercel.com/sso-api?url=x',
};

// DEBT-505, DEBT-523: the watcher and the watches all ran lately.
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function runningScheduledChecks(): ScheduledWorkflowsStatus {
  const createdAt = new Date(now.getTime() - 30 * DAY_MS);
  return {
    workflows: [OPERATIONAL_ALERT_WATCHER_WORKFLOW, ...SCHEDULED_WATCHES].map(
      (path) => ({ path, state: 'active', createdAt }),
    ),
    watcherLastSuccessAt: new Date(now.getTime() - DAY_MS),
    watchLastScheduledSuccessAt: {
      [PRODUCTION_RELEASE_WATCH_WORKFLOW]: new Date(now.getTime() - HOUR_MS),
      [UPSTREAM_ADVISORY_WATCH_WORKFLOW]: new Date(now.getTime() - HOUR_MS),
    },
  };
}

// Only the alert watcher has stopped: its workflow is gone.
export function watcherGone(): ScheduledWorkflowsStatus {
  const running = runningScheduledChecks();
  return {
    ...running,
    workflows: running.workflows.filter(
      (workflow) => workflow.path !== OPERATIONAL_ALERT_WATCHER_WORKFLOW,
    ),
    watcherLastSuccessAt: null,
  };
}

export function createDeps(): {
  deps: SendDueRenewalNoticesJobDeps;
  listDue: ReturnType<typeof vi.fn<AnnualRenewals['listDue']>>;
  listPastNoticeDeadline: ReturnType<
    typeof vi.fn<AnnualRenewals['listPastNoticeDeadline']>
  >;
  listActiveMonthly: ReturnType<
    typeof vi.fn<AnnualRenewals['listActiveMonthly']>
  >;
  listAnniversaryReminders: ReturnType<
    typeof vi.fn<AnnualRenewals['listAnniversaryReminders']>
  >;
  execute: ReturnType<
    typeof vi.fn<
      SendDueRenewalNoticesJobDeps['sendDueRenewalNotices']['execute']
    >
  >;
  pruneExpiredTrialPaymentMethodSetups: ReturnType<
    typeof vi.fn<
      SendDueRenewalNoticesJobDeps['pruneExpiredTrialPaymentMethodSetups']
    >
  >;
  logger: FakeLogger;
  alerts: FakeOperationalAlerts;
} {
  const listDue = vi.fn<AnnualRenewals['listDue']>(async () => [
    {
      externalSubscriptionId: 'sub_annual_123',
      renewalAt: new Date('2026-09-06T12:00:00.000Z'),
      destination: 'subscriber@example.com',
    },
  ]);
  const execute = vi.fn<
    SendDueRenewalNoticesJobDeps['sendDueRenewalNotices']['execute']
  >(
    async (): Promise<SendDueRenewalNoticesResult> => ({
      queued: 2,
      queueFailures: 0,
      rejectedNotices: 0,
      selected: 2,
      staleUnknown: 0,
      dispatchFailures: 0,
    }),
  );
  const monotonicNow = vi
    .fn<() => number>()
    .mockReturnValueOnce(1_000)
    .mockReturnValueOnce(1_250);
  const listPastNoticeDeadline = vi.fn<
    AnnualRenewals['listPastNoticeDeadline']
  >(async () => []);
  const listActiveMonthly = vi.fn<AnnualRenewals['listActiveMonthly']>(
    async () => [],
  );
  const listAnniversaryReminders = vi.fn<
    AnnualRenewals['listAnniversaryReminders']
  >(async () => []);
  const pruneExpiredTrialPaymentMethodSetups = vi.fn(async () => 3);
  const logger = new FakeLogger();
  const alerts = new FakeOperationalAlerts();
  // DEBT-505: this cycle's drill is already claimed by default, so each test
  // sees only the alerts it is about.
  return {
    alerts,
    listDue,
    listPastNoticeDeadline,
    listActiveMonthly,
    listAnniversaryReminders,
    execute,
    pruneExpiredTrialPaymentMethodSetups,
    logger,
    deps: {
      now: () => now,
      monotonicNow,
      renewalQueries: {
        countCheckoutConsentGaps: async () => ({
          missingConsents: 0,
          missingAcknowledgments: 0,
        }),
        listDue,
        listPastNoticeDeadline,
        listActiveMonthly,
        listAnniversaryReminders,
      },
      sendDueRenewalNotices: { execute },
      pruneExpiredTrialPaymentMethodSetups,
      logger,
      alerts,
      // DEBT-505: GitHub's scheduled checks all run, by default.
      scheduledWorkflows: {
        read: async () => runningScheduledChecks(),
      },
      // DEBT-542: the `dev` preview answers with Vercel's login, by default.
      previewLogin: {
        origin: PREVIEW_ORIGIN,
        reader: { read: async () => VERCEL_LOGIN },
      },
      alertDrillCycles: {
        claim: async () => false,
        release: async () => {},
      },
      // DEBT-503: every bucket was already rolled up, by default.
      clerkBackendCallUsage: { rollUp: async () => 0 },
      // DEBT-501 item 9: the daily reconcile runs, by default.
      reconcileRuns: new FakeStripeReconcileRunRepository([
        {
          startedAt: new Date(now.getTime() - HOUR_MS),
          finishedAt: new Date(now.getTime() - HOUR_MS),
        },
      ]),
      annualPlan: {
        planName: 'Pro Annual',
        amountCents: 19900,
        currency: 'usd',
        frequency: 'year',
        disclosureVersion: '2026-08-05',
        cancellationMethod:
          'Cancel on the Billing page in the app or email support@addictionboards.com.',
      },
      monthlyPlan: {
        planName: 'Pro Monthly',
        amountCents: 2900,
        currency: 'usd',
        frequency: 'month',
        disclosureVersion: '2026-09-27',
        cancellationMethod:
          'Cancel on the Billing page in the app or email support@addictionboards.com.',
      },
    },
  };
}
