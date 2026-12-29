import { and, eq } from 'drizzle-orm';
import pino from 'pino';
import { createSendRenewalNoticesCronHandler } from '@/app/api/cron/send-renewal-notices/route';
import {
  rateLimits,
  renewalNoticeDeliveries,
  stripeSubscriptions,
} from '@/db/schema';
import { type ContainerPrimitives, createContainer } from '@/lib/container';
import type { SignedOutReader } from '@/src/adapters/jobs/preview-login-check';
import {
  OPERATIONAL_ALERT_WATCHER_WORKFLOW,
  PRODUCTION_RELEASE_WATCH_WORKFLOW,
  SCHEDULED_WATCHES,
  type ScheduledWorkflows,
  UPSTREAM_ADVISORY_WATCH_WORKFLOW,
} from '@/src/adapters/jobs/scheduled-checks';
import type { DrizzleDb } from '@/src/adapters/shared/database-types';
import {
  FakeOperationalAlerts,
  FakeTransactionalEmailGateway,
} from '@/src/application/test-helpers/fakes';
import { DAY_MS } from '@/src/domain/services';
import {
  type CleanupState,
  closeConnection,
  createIntegrationDb,
  createUser,
  type IntegrationDb,
} from './helpers';

// The renewal job's outside checks, answered without leaving the test.

// DEBT-505, DEBT-523: tests never call GitHub; here its scheduled checks,
// the watcher and the watches all ran at `at`.
export function scheduledWorkflowsRunningAt(at: Date): ScheduledWorkflows {
  return {
    read: async () => ({
      workflows: [OPERATIONAL_ALERT_WATCHER_WORKFLOW, ...SCHEDULED_WATCHES].map(
        (path) => ({ path, state: 'active', createdAt: at }),
      ),
      watcherLastSuccessAt: at,
      watchLastScheduledSuccessAt: {
        [PRODUCTION_RELEASE_WATCH_WORKFLOW]: at,
        [UPSTREAM_ADVISORY_WATCH_WORKFLOW]: at,
      },
    }),
  };
}

// DEBT-542: tests never call the preview; here the `dev` alias answers with
// Vercel's login.
export const PREVIEW_LOGIN_CHECK_ORIGIN =
  'https://naltrexone-university-git-dev-team-slug.vercel.app';
export const previewAnsweringWithLogin: SignedOutReader = {
  read: async () => ({
    status: 302,
    location: 'https://vercel.com/sso-api?url=x',
  }),
};

export function recordOpenPreviewRead(requested: string[]): SignedOutReader {
  return {
    read: async (url) => {
      requested.push(url.href);
      return { status: 200, location: null };
    },
  };
}

// The test clock is on a six-hour cooldown window boundary.
export async function previewAlertCount(
  db: DrizzleDb,
  key: string,
  windowStart: Date,
): Promise<number> {
  const row = await db.query.rateLimits.findFirst({
    where: and(
      eq(rateLimits.key, key),
      eq(rateLimits.windowStart, windowStart),
    ),
  });
  return row?.count ?? 0;
}

// Real cron wiring, with outside reads confined to test fixtures.
export function createRenewalJobHarness(input: {
  db: IntegrationDb;
  now: Date;
  env: ContainerPrimitives['env'];
  cleanup: CleanupState;
  renewalSubscriptionIds: string[];
}) {
  const { db, env, now, cleanup } = input;
  function renewalHandler(
    email: FakeTransactionalEmailGateway,
    requested?: string[],
    check?: {
      db: IntegrationDb;
      alerts: FakeOperationalAlerts;
      logger: ContainerPrimitives['logger'];
    },
  ) {
    cleanup.rateLimitKeys.push(
      'cron:send-renewal-notices',
      'operational-alert:operational_alert_drill',
      'operational-alert:checkout_consent_missing',
      'operational-alert:checkout_acknowledgment_missing',
    );
    return createSendRenewalNoticesCronHandler(() =>
      createContainer({
        primitives: {
          db: check?.db ?? db,
          env,
          now: () => now,
          ...(check ? { logger: check.logger } : {}),
        },
        gateways: {
          ...(check ? { createOperationalAlerts: () => check.alerts } : {}),
          createTransactionalEmailGateway: () => email,
          createScheduledWorkflows: () => scheduledWorkflowsRunningAt(now),
          createSignedOutReader: () =>
            requested
              ? recordOpenPreviewRead(requested)
              : previewAnsweringWithLogin,
        },
      }),
    );
  }

  async function runWithUnreadableConsent(request: Request) {
    const user = await createUser(db, cleanup);
    const subscriptionId = `sub_${crypto.randomUUID()}`;
    input.renewalSubscriptionIds.push(subscriptionId);
    await db.insert(stripeSubscriptions).values({
      userId: user.id,
      stripeSubscriptionId: subscriptionId,
      status: 'active',
      startedAt: new Date(now.getTime() - DAY_MS),
      priceId: env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL,
      currentPeriodEnd: new Date(now.getTime() + 30 * DAY_MS),
      cancelAtPeriodEnd: false,
    });
    const alerts = new FakeOperationalAlerts();
    // Return the drill's claim as the normal test alert channel does.
    alerts.nextOutcomes('failed');
    const checkoutAlerts = () =>
      alerts.raised.filter(({ kind }) => kind.startsWith('checkout_'));
    const alertsAtDispatch: number[] = [];
    const email = new FakeTransactionalEmailGateway({
      configured: true,
      onSend: () => {
        alertsAtDispatch.push(checkoutAlerts().length);
      },
    });
    const errors: unknown[] = [];
    const logger = pino(
      { level: 'error' },
      {
        write(line: string) {
          const entry = JSON.parse(line);
          if (entry.msg === 'Checkout consent check failed')
            errors.push(entry.error);
        },
      },
    );
    // Only this connection sees the incomplete table. Postgres rejects
    // the watch's SELECT while dispatch still uses the real delivery rows.
    const isolated = createIntegrationDb();
    try {
      await isolated.sql`CREATE TEMPORARY TABLE renewal_consent_records (id uuid)`;
      const handler = renewalHandler(email, undefined, {
        db: isolated.db,
        alerts,
        logger,
      });
      const response = await handler(request);
      const deliveries = await db.query.renewalNoticeDeliveries.findMany({
        where: eq(renewalNoticeDeliveries.stripeSubscriptionId, subscriptionId),
      });
      return {
        response,
        alertsAtDispatch,
        checkoutAlerts: checkoutAlerts(),
        statuses: deliveries.map(({ status }) => status),
        errors,
      };
    } finally {
      await closeConnection(isolated.sql);
    }
  }
  return { renewalHandler, runWithUnreadableConsent };
}
