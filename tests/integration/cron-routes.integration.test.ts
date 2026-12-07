import { randomUUID } from 'node:crypto';
import { and, sql as drizzleSql, eq, gte, inArray } from 'drizzle-orm';
import Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createReconcileStripeSubscriptionsCronHandler,
  GET as reconcileGet,
  POST as reconcilePost,
} from '@/app/api/cron/reconcile-stripe-subscriptions/route';
import { createSendRenewalNoticesCronHandler } from '@/app/api/cron/send-renewal-notices/route';
import { maxDuration as healthMaxDurationSeconds } from '@/app/api/health/route';
import * as schema from '@/db/schema';
import { createContainer } from '@/lib/container';
import { env } from '@/lib/env';
import { STRIPE_API_VERSION } from '@/lib/stripe-api-version';
import { SIGNED_OUT_READ_TIMEOUT_MS } from '@/src/adapters/gateways/signed-out-reader';
import { operationalAlertDrillCycle } from '@/src/adapters/jobs/operational-alert-drill';
import { CLERK_BACKEND_CALL_USAGE_BUCKETS } from '@/src/adapters/shared/clerk-backend-call-keys';
import { FakeTransactionalEmailGateway } from '@/src/application/test-helpers/fakes';
import { DAY_MS } from '@/src/domain/services';
import { loadJsonFixture } from '@/tests/shared/load-json-fixture';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createUser,
} from './helpers';
import {
  PREVIEW_LOGIN_CHECK_ORIGIN,
  previewAlertCount,
  previewAnsweringWithLogin,
  recordOpenPreviewRead,
  scheduledWorkflowsRunningAt,
} from './renewal-job-checks-test-helpers';
import { resetToRecentReconcileRun } from './stripe-reconcile-run-test-helpers';

const { db, sql } = createIntegrationDb();
const cleanup = createCleanupState();
const renewalSubscriptionIds: string[] = [];
const subscriptionsToRestore: ReconciliationRow[] = [];
const stripeCustomerUserIdsToDelete: string[] = [];
const clerkEventIdsToDelete: string[] = [];
const deletedStripeCustomerIds: string[] = [];
// DEBT-501 item 1: each subscriptions request's time limit, as the SDK sent it.
const subscriptionRequestTimeouts: number[] = [];
const CRON_SECRET = 'debt468-cron-integration-only';
const MONTHLY_PRICE_ID = 'price_debt468_monthly';
const ANNUAL_PRICE_ID = 'price_debt468_annual';
const NOW = new Date('2026-08-16T12:00:00.000Z');
const runningScheduledWorkflows = scheduledWorkflowsRunningAt(NOW);

type StripeSubscriptionFixture = {
  id: string;
  customer: string;
  status: schema.StripeSubscriptionStatus;
  cancel_at_period_end: boolean;
  start_date: number;
  billing_cycle_anchor: number;
  metadata?: Record<string, string>;
  items: {
    data: Array<{
      current_period_end: number;
      price: { id: string };
    }>;
  };
};

type ReconciliationRow = {
  id: string;
  userId: string;
  stripeSubscriptionId: string;
  status: schema.StripeSubscriptionStatus;
  priceId: string;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  version: number;
  updatedAt: Date;
  stripeCustomerId: string | null;
};

class ReconciliationStripeResponse extends Stripe.HttpClientResponse {
  private readonly rawResponse: Record<string, unknown> = {};

  constructor(private readonly body: object) {
    super(200, { 'request-id': 'req_debt468_integration' });
  }

  override getRawResponse(): Record<string, unknown> {
    return this.rawResponse;
  }

  override toStream(): never {
    throw new Error('Unexpected streaming Stripe response');
  }

  override async toJSON(): Promise<object> {
    return this.body;
  }
}

class ReconciliationStripeHttpClient extends Stripe.HttpClient {
  constructor(
    private readonly subscriptions: ReadonlyMap<
      string,
      StripeSubscriptionFixture
    >,
  ) {
    super();
  }

  override getClientName(): string {
    return 'debt468-integration';
  }

  override async makeRequest(
    _host: string,
    _port: string,
    path: string,
    method: string,
    _headers: object,
    _requestData: string | null,
    _protocol: string,
    timeout: number,
  ): Promise<Stripe.HttpClientResponse> {
    if (path.startsWith('/v1/subscriptions')) {
      subscriptionRequestTimeouts.push(timeout);
    }
    const deleteMatch = /^\/v1\/customers\/([^?/]+)$/.exec(path);
    if (method === 'DELETE' && deleteMatch?.[1]) {
      const stripeCustomerId = decodeURIComponent(deleteMatch[1]);
      deletedStripeCustomerIds.push(stripeCustomerId);
      return new ReconciliationStripeResponse({
        id: stripeCustomerId,
        object: 'customer',
        deleted: true,
      });
    }
    if (method !== 'GET') {
      throw new Error(`Unexpected Stripe request: ${method} ${path}`);
    }

    const retrieveMatch = /^\/v1\/subscriptions\/([^?]+)$/.exec(path);
    if (retrieveMatch?.[1]) {
      const subscriptionId = decodeURIComponent(retrieveMatch[1]);
      const subscription = this.subscriptions.get(subscriptionId);
      if (!subscription) {
        throw new Error(`Unexpected subscription retrieval: ${subscriptionId}`);
      }
      return new ReconciliationStripeResponse(subscription);
    }

    if (path.startsWith('/v1/subscriptions?')) {
      return new ReconciliationStripeResponse({
        object: 'list',
        data: [],
        has_more: false,
        url: '/v1/subscriptions',
      });
    }

    throw new Error(`Unexpected Stripe request: ${method} ${path}`);
  }
}

function createTestEnv() {
  return {
    ...env,
    CRON_SECRET,
    PREVIEW_LOGIN_CHECK_ORIGIN,
    NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY: MONTHLY_PRICE_ID,
    NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL: ANNUAL_PRICE_ID,
  };
}

function createReconciliationStripe(input: {
  rows: ReconciliationRow[];
  targetSubscriptionId: string;
}): Stripe {
  const event = loadJsonFixture<{
    data: { object: StripeSubscriptionFixture };
  }>('stripe/customer.subscription.updated.json');
  const base = event.data.object;
  const [baseItem] = base.items.data;
  if (!baseItem) throw new Error('Stripe fixture is missing its item');
  const externalSubscriptions = new Map(
    input.rows.map((row) => {
      const isTarget = row.stripeSubscriptionId === input.targetSubscriptionId;
      const fixture: StripeSubscriptionFixture = {
        ...base,
        id: row.stripeSubscriptionId,
        customer:
          row.stripeCustomerId ?? `cus_${randomUUID().replaceAll('-', '')}`,
        status: isTarget ? 'canceled' : row.status,
        cancel_at_period_end: row.cancelAtPeriodEnd,
        metadata: { ...(base.metadata ?? {}), user_id: row.userId },
        items: {
          ...base.items,
          data: [
            {
              ...baseItem,
              current_period_end: Math.floor(
                (isTarget
                  ? NOW.getTime() - DAY_MS
                  : row.currentPeriodEnd.getTime()) / 1000,
              ),
              price: { ...baseItem.price, id: MONTHLY_PRICE_ID },
            },
          ],
        },
      };
      return [row.stripeSubscriptionId, fixture] as const;
    }),
  );

  return new Stripe('sk_test_debt468_cron_integration', {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 0,
    httpClient: new ReconciliationStripeHttpClient(externalSubscriptions),
  });
}

function authorizedRequest(url: string): Request {
  return new Request(url, {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

// The database's clock when the suite starts, which stamps the usage rows
// its cron runs write.
let suiteStartedAt: Date;
beforeAll(async () => {
  const [row] = await db.execute<{ now: string }>(drizzleSql`SELECT now()`);
  suiteStartedAt = new Date(row?.now ?? Number.NaN);
  await resetToRecentReconcileRun(db, NOW);
});

afterEach(async () => {
  await resetToRecentReconcileRun(db, NOW);
  for (const subscription of subscriptionsToRestore) {
    await db
      .update(schema.stripeSubscriptions)
      .set({
        status: subscription.status,
        priceId: subscription.priceId,
        currentPeriodEnd: subscription.currentPeriodEnd,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        version: subscription.version,
        updatedAt: subscription.updatedAt,
      })
      .where(eq(schema.stripeSubscriptions.id, subscription.id));
  }
  subscriptionsToRestore.length = 0;
  if (stripeCustomerUserIdsToDelete.length > 0) {
    await db
      .delete(schema.stripeCustomers)
      .where(
        inArray(schema.stripeCustomers.userId, stripeCustomerUserIdsToDelete),
      );
  }
  stripeCustomerUserIdsToDelete.length = 0;
  if (clerkEventIdsToDelete.length > 0) {
    // pending_stripe_cancellations cascades from clerk_events.
    await db
      .delete(schema.clerkEvents)
      .where(inArray(schema.clerkEvents.id, clerkEventIdsToDelete));
  }
  clerkEventIdsToDelete.length = 0;
  deletedStripeCustomerIds.length = 0;
  subscriptionRequestTimeouts.length = 0;
  if (renewalSubscriptionIds.length > 0) {
    await db
      .delete(schema.renewalNoticeDeliveries)
      .where(
        inArray(
          schema.renewalNoticeDeliveries.stripeSubscriptionId,
          renewalSubscriptionIds,
        ),
      );
  }
  renewalSubscriptionIds.length = 0;
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  // The routes' real wiring rolls up the production buckets (DEBT-503).
  // Only the rows this suite wrote go; integration files run one at a time.
  await db.delete(schema.clerkBackendCallUsage).where(
    and(
      inArray(
        schema.clerkBackendCallUsage.bucket,
        CLERK_BACKEND_CALL_USAGE_BUCKETS.map(({ bucket }) => bucket),
      ),
      gte(schema.clerkBackendCallUsage.createdAt, suiteStartedAt),
    ),
  );
  await closeConnection(sql);
});

// Either answer means the roll-up ran; a broken wiring answers 'unavailable'.
const ROLLED_UP_OR_CURRENT = expect.stringMatching(/^(rolled_up|up_to_date)$/);

describe('reconcile Stripe subscriptions cron route', () => {
  it('runs the production URL through container wiring and persists Stripe state', async () => {
    const user = await createUser(db, cleanup);
    const externalSubscriptionId = `sub_${randomUUID().replaceAll('-', '')}`;
    await db.insert(schema.stripeSubscriptions).values({
      userId: user.id,
      stripeSubscriptionId: externalSubscriptionId,
      status: 'active',
      priceId: MONTHLY_PRICE_ID,
      currentPeriodEnd: new Date(NOW.getTime() + 30 * DAY_MS),
      cancelAtPeriodEnd: false,
    });
    const reconciliationRows = await db
      .select({
        id: schema.stripeSubscriptions.id,
        userId: schema.stripeSubscriptions.userId,
        stripeSubscriptionId: schema.stripeSubscriptions.stripeSubscriptionId,
        status: schema.stripeSubscriptions.status,
        priceId: schema.stripeSubscriptions.priceId,
        currentPeriodEnd: schema.stripeSubscriptions.currentPeriodEnd,
        cancelAtPeriodEnd: schema.stripeSubscriptions.cancelAtPeriodEnd,
        version: schema.stripeSubscriptions.version,
        updatedAt: schema.stripeSubscriptions.updatedAt,
        stripeCustomerId: schema.stripeCustomers.stripeCustomerId,
      })
      .from(schema.stripeSubscriptions)
      .leftJoin(
        schema.stripeCustomers,
        eq(schema.stripeCustomers.userId, schema.stripeSubscriptions.userId),
      );
    subscriptionsToRestore.push(
      ...reconciliationRows.filter(
        (row) => row.stripeSubscriptionId !== externalSubscriptionId,
      ),
    );
    stripeCustomerUserIdsToDelete.push(
      ...reconciliationRows
        .filter((row) => row.stripeCustomerId === null)
        .map((row) => row.userId),
    );
    const stripe = createReconciliationStripe({
      rows: reconciliationRows,
      targetSubscriptionId: externalSubscriptionId,
    });
    cleanup.rateLimitKeys.push('cron:reconcile-stripe-subscriptions');
    const handler = createReconcileStripeSubscriptionsCronHandler(() =>
      createContainer({
        primitives: {
          db,
          env: createTestEnv(),
          getStripe: () => stripe,
          now: () => NOW,
        },
      }),
    );

    const response = await handler(
      authorizedRequest(
        'http://localhost/api/cron/reconcile-stripe-subscriptions?dryRun=false&scope=all',
      ),
    );

    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      scanned: number;
      updated: number;
      failed: number;
      failures: Array<{ stripeSubscriptionId: string; error: string }>;
      clerkBackendCallUsage: string;
    };
    expect(result.failures).toEqual([]);
    expect(result.clerkBackendCallUsage).toEqual(ROLLED_UP_OR_CURRENT);
    expect(result.failed).toBe(0);
    expect(result.scanned).toBeGreaterThanOrEqual(1);
    expect(result.updated).toBe(result.scanned);
    // DEBT-501 item 9: the scheduled full run records its start and finish.
    await expect(
      db.query.stripeReconcileRuns.findMany({
        where: eq(schema.stripeReconcileRuns.startedAt, NOW),
      }),
    ).resolves.toMatchObject([{ finishedAt: NOW, failedSubscriptionIds: [] }]);
    // No request may wait out the SDK's 80-second default.
    expect(subscriptionRequestTimeouts.length).toBeGreaterThan(0);
    expect(new Set(subscriptionRequestTimeouts)).toEqual(new Set([5_000]));
    await expect(
      db.query.stripeSubscriptions.findFirst({
        where: eq(schema.stripeSubscriptions.userId, user.id),
      }),
    ).resolves.toMatchObject({
      stripeSubscriptionId: externalSubscriptionId,
      status: 'canceled',
      currentPeriodEnd: new Date(NOW.getTime() - DAY_MS),
    });
    await expect(
      db.query.stripeCustomers.findFirst({
        where: eq(schema.stripeCustomers.userId, user.id),
      }),
    ).resolves.toMatchObject({ userId: user.id });
  });
});

describe('reconcile Stripe subscriptions cron route drain wiring', () => {
  it('drains a stale pending customer cleanup through container wiring', async () => {
    const reconciliationRows = await db
      .select({
        id: schema.stripeSubscriptions.id,
        userId: schema.stripeSubscriptions.userId,
        stripeSubscriptionId: schema.stripeSubscriptions.stripeSubscriptionId,
        status: schema.stripeSubscriptions.status,
        priceId: schema.stripeSubscriptions.priceId,
        currentPeriodEnd: schema.stripeSubscriptions.currentPeriodEnd,
        cancelAtPeriodEnd: schema.stripeSubscriptions.cancelAtPeriodEnd,
        version: schema.stripeSubscriptions.version,
        updatedAt: schema.stripeSubscriptions.updatedAt,
        stripeCustomerId: schema.stripeCustomers.stripeCustomerId,
      })
      .from(schema.stripeSubscriptions)
      .leftJoin(
        schema.stripeCustomers,
        eq(schema.stripeCustomers.userId, schema.stripeSubscriptions.userId),
      );
    subscriptionsToRestore.push(...reconciliationRows);
    stripeCustomerUserIdsToDelete.push(
      ...reconciliationRows
        .filter((row) => row.stripeCustomerId === null)
        .map((row) => row.userId),
    );
    const stripe = createReconciliationStripe({
      rows: reconciliationRows,
      targetSubscriptionId: 'sub_none',
    });
    const container = createContainer({
      primitives: {
        db,
        env: createTestEnv(),
        getStripe: () => stripe,
        now: () => NOW,
      },
    });
    const eventId = `evt_${randomUUID().replaceAll('-', '')}`;
    const stripeCustomerId = `cus_${randomUUID().replaceAll('-', '')}`;
    clerkEventIdsToDelete.push(eventId);
    await container.createClerkEventRepository().claim(eventId, 'user.deleted');
    await db.insert(schema.pendingStripeCancellations).values({
      eventId,
      stripeCustomerId,
      createdAt: new Date(Date.now() - DAY_MS),
    });
    cleanup.rateLimitKeys.push('cron:reconcile-stripe-subscriptions');
    const handler = createReconcileStripeSubscriptionsCronHandler(
      () => container,
    );

    const response = await handler(
      authorizedRequest(
        'http://localhost/api/cron/reconcile-stripe-subscriptions?dryRun=false&scope=all',
      ),
    );

    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      pendingStripeCustomerCleanups: { drained: number; failed: number };
    };
    expect(result.pendingStripeCustomerCleanups).toMatchObject({
      drained: 1,
      failed: 0,
    });
    expect(deletedStripeCustomerIds).toEqual([stripeCustomerId]);
    await expect(
      db.query.pendingStripeCancellations.findFirst({
        where: eq(schema.pendingStripeCancellations.eventId, eventId),
      }),
    ).resolves.toBeUndefined();
    await expect(
      db.query.clerkEvents.findFirst({
        where: eq(schema.clerkEvents.id, eventId),
      }),
    ).resolves.toMatchObject({ processedAt: expect.any(Date), error: null });
  });
});

describe('send renewal notices cron route', () => {
  it('waits longer than the health route may run', () => {
    expect(healthMaxDurationSeconds).toBeGreaterThan(0);
    expect(SIGNED_OUT_READ_TIMEOUT_MS).toBeGreaterThan(
      healthMaxDurationSeconds * 1000,
    );
  });

  it.each(['annual', 'monthly'] as const)(
    'selects %s reminders from 30 through 39 days and does not resend them',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/cron-routes.integration.test.ts',
          title:
            'selects %s reminders from 30 through 39 days and does not resend them',
        },
      },
    },
    async (plan) => {
      const idsByDays = new Map<number, string>();
      for (const days of [29, 30, 39, 40]) {
        const user = await createUser(db, cleanup);
        const externalSubscriptionId = `sub_${randomUUID().replaceAll('-', '')}`;
        idsByDays.set(days, externalSubscriptionId);
        renewalSubscriptionIds.push(externalSubscriptionId);
        const applicableAt = new Date(NOW.getTime() + days * DAY_MS);
        const anchor = new Date(applicableAt);
        anchor.setUTCFullYear(anchor.getUTCFullYear() - 1);
        const currentPeriodEnd = new Date(applicableAt);
        if (plan === 'monthly') {
          currentPeriodEnd.setUTCMonth(currentPeriodEnd.getUTCMonth() - 1);
          if (currentPeriodEnd <= NOW)
            currentPeriodEnd.setTime(applicableAt.getTime());
        }
        await db.insert(schema.stripeSubscriptions).values({
          userId: user.id,
          stripeSubscriptionId: externalSubscriptionId,
          status: 'active',
          priceId: plan === 'annual' ? ANNUAL_PRICE_ID : MONTHLY_PRICE_ID,
          currentPeriodEnd,
          cancelAtPeriodEnd: false,
          startedAt: anchor,
          billingCycleAnchor: anchor,
        });
      }
      const email = new FakeTransactionalEmailGateway({ configured: true });
      cleanup.rateLimitKeys.push(
        'cron:send-renewal-notices',
        'operational-alert:operational_alert_drill',
      );
      const handler = createSendRenewalNoticesCronHandler(() =>
        createContainer({
          primitives: { db, env: createTestEnv(), now: () => NOW },
          gateways: {
            createTransactionalEmailGateway: () => email,
            createScheduledWorkflows: () => runningScheduledWorkflows,
            createSignedOutReader: () => previewAnsweringWithLogin,
          },
        }),
      );
      const response = await handler(
        authorizedRequest('http://localhost/api/cron/send-renewal-notices'),
      );
      expect(response.status).toBe(200);
      const noticesPerRenewal = plan === 'annual' ? 2 : 1;
      await expect(response.json()).resolves.toMatchObject({
        previewLogin: 'login',
        queued: 2 * noticesPerRenewal,
        dispatchFailures: 0,
      });
      const deliveries = await db
        .select()
        .from(schema.renewalNoticeDeliveries)
        .where(
          inArray(schema.renewalNoticeDeliveries.stripeSubscriptionId, [
            ...idsByDays.values(),
          ]),
        );
      for (const [days, id] of idsByDays) {
        const selected = deliveries.filter(
          (row) => row.stripeSubscriptionId === id,
        );
        expect(selected).toHaveLength(
          days === 30 || days === 39 ? noticesPerRenewal : 0,
        );
        for (const row of selected) {
          expect(row).toMatchObject({
            status: 'accepted',
            applicableAt: new Date(NOW.getTime() + days * DAY_MS),
          });
        }
      }
      expect(email.sendInputs).toHaveLength(2 * noticesPerRenewal);
      const repeated = await handler(
        authorizedRequest('http://localhost/api/cron/send-renewal-notices'),
      );
      expect(repeated.status).toBe(200);
      await expect(repeated.json()).resolves.toMatchObject({ queued: 0 });
      expect(email.sendInputs).toHaveLength(2 * noticesPerRenewal);
    },
  );

  it('runs the production URL through container wiring and persists deliveries', async () => {
    const user = await createUser(db, cleanup);
    const externalSubscriptionId = `sub_${randomUUID().replaceAll('-', '')}`;
    renewalSubscriptionIds.push(externalSubscriptionId);
    await db.insert(schema.stripeSubscriptions).values({
      userId: user.id,
      stripeSubscriptionId: externalSubscriptionId,
      status: 'active',
      priceId: ANNUAL_PRICE_ID,
      currentPeriodEnd: new Date(NOW.getTime() + 30 * DAY_MS),
      cancelAtPeriodEnd: false,
    });
    const requested: string[] = [];
    const alertKey = 'operational-alert:preview_login_unconfirmed';
    const priorCount = await previewAlertCount(db, alertKey, NOW);
    const email = new FakeTransactionalEmailGateway({ configured: true });
    cleanup.rateLimitKeys.push(
      alertKey,
      'cron:send-renewal-notices',
      'operational-alert:operational_alert_drill',
    );
    const handler = createSendRenewalNoticesCronHandler(() =>
      createContainer({
        primitives: {
          db,
          env: createTestEnv(),
          now: () => NOW,
        },
        gateways: {
          createTransactionalEmailGateway: () => email,
          createScheduledWorkflows: () => runningScheduledWorkflows,
          createSignedOutReader: () => recordOpenPreviewRead(requested),
        },
      }),
    );

    const response = await handler(
      authorizedRequest('http://localhost/api/cron/send-renewal-notices'),
    );

    expect(requested).toEqual([`${PREVIEW_LOGIN_CHECK_ORIGIN}/api/health`]);
    expect(await previewAlertCount(db, alertKey, NOW)).toBe(priorCount + 1);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      subscriptions: 1,
      queued: 2,
      dispatchFailures: 0,
      // DEBT-505: Sentry is off here, so the drill cannot be sent; the job
      // gives its cycle back for the next run.
      alertDrill: 'not_sent',
      scheduledChecks: 'running',
      previewLogin: 'not_login',
      stripeReconcile: { reconcile: 'running', failingRows: 0 },
      clerkBackendCallUsage: ROLLED_UP_OR_CURRENT,
    });
    await expect(
      db.query.operationalAlertDrills.findFirst({
        where: eq(
          schema.operationalAlertDrills.cycle,
          operationalAlertDrillCycle(NOW),
        ),
      }),
    ).resolves.toBeUndefined();
    const deliveries = await db
      .select()
      .from(schema.renewalNoticeDeliveries)
      .where(
        eq(
          schema.renewalNoticeDeliveries.stripeSubscriptionId,
          externalSubscriptionId,
        ),
      );
    expect(deliveries).toHaveLength(2);
    expect(deliveries.map((delivery) => delivery.noticeKind).sort()).toEqual([
      'annual_reminder',
      'renewal_notice',
    ]);
    expect(deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'accepted' }),
        expect.objectContaining({ status: 'accepted' }),
      ]),
    );
    expect(email.sendInputs).toHaveLength(2);
  });
});

// DEBT-414 F02: a monthly subscriber's yearly reminder through the
// production wiring: real selection SQL, scheduling, dispatch revalidation.
describe('send renewal notices cron route: monthly anniversary', () => {
  it('queues and sends the yearly reminder before the renewal that starts another year', async () => {
    const user = await createUser(db, cleanup);
    const externalSubscriptionId = `sub_${randomUUID().replaceAll('-', '')}`;
    renewalSubscriptionIds.push(externalSubscriptionId);
    // Service and billing began 2025-09-17, so the renewal carrying service
    // into a second year is 2026-09-17: 32 days after NOW.
    const anchor = new Date('2025-09-17T12:00:00.000Z');
    await db.insert(schema.stripeSubscriptions).values({
      userId: user.id,
      stripeSubscriptionId: externalSubscriptionId,
      status: 'active',
      priceId: MONTHLY_PRICE_ID,
      currentPeriodEnd: new Date('2026-08-17T12:00:00.000Z'),
      cancelAtPeriodEnd: false,
      startedAt: anchor,
      billingCycleAnchor: anchor,
    });
    const email = new FakeTransactionalEmailGateway({ configured: true });
    cleanup.rateLimitKeys.push(
      'cron:send-renewal-notices',
      'operational-alert:operational_alert_drill',
    );
    const handler = createSendRenewalNoticesCronHandler(() =>
      createContainer({
        primitives: {
          db,
          env: createTestEnv(),
          now: () => NOW,
        },
        gateways: {
          createTransactionalEmailGateway: () => email,
          createScheduledWorkflows: () => runningScheduledWorkflows,
          createSignedOutReader: () => previewAnsweringWithLogin,
        },
      }),
    );

    const response = await handler(
      authorizedRequest('http://localhost/api/cron/send-renewal-notices'),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      anniversaries: 1,
      queued: 1,
      dispatchFailures: 0,
    });
    const deliveries = await db
      .select()
      .from(schema.renewalNoticeDeliveries)
      .where(
        eq(
          schema.renewalNoticeDeliveries.stripeSubscriptionId,
          externalSubscriptionId,
        ),
      );
    expect(deliveries).toEqual([
      expect.objectContaining({
        noticeKind: 'anniversary_reminder',
        applicableAt: new Date('2026-09-17T12:00:00.000Z'),
        destination: user.email,
        status: 'accepted',
      }),
    ]);
    expect(email.sendInputs).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          to: user.email,
          subject:
            'Addiction Boards — Yearly reminder about your monthly subscription',
        }),
      }),
    ]);
  });
});

describe('reconcile Stripe subscriptions route exports', () => {
  it.each([
    { method: 'GET', invoke: reconcileGet },
    { method: 'POST', invoke: reconcilePost },
  ])(
    'rejects an unauthenticated $method through the exported handler',
    async ({ invoke }) => {
      const response = await invoke(
        new Request(
          'http://localhost/api/cron/reconcile-stripe-subscriptions?dryRun=false',
        ),
      );

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' });
    },
  );
});

describe('cron authorization', () => {
  it.each([
    {
      label: 'reconciliation',
      url: 'http://localhost/api/cron/reconcile-stripe-subscriptions?dryRun=false&scope=all',
      createHandler: () =>
        createReconcileStripeSubscriptionsCronHandler(() =>
          createContainer({ primitives: { db, env: createTestEnv() } }),
        ),
    },
    {
      label: 'renewal notices',
      url: 'http://localhost/api/cron/send-renewal-notices',
      createHandler: () =>
        createSendRenewalNoticesCronHandler(() =>
          createContainer({ primitives: { db, env: createTestEnv() } }),
        ),
    },
  ])(
    'rejects the $label production URL without authorization',
    async (input) => {
      const response = await input.createHandler()(new Request(input.url));

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' });
    },
  );
});
