import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import Stripe from 'stripe';
import { syncCheckoutSuccess } from '@/app/(marketing)/checkout/success/checkout-success-sync';
import {
  renewalConsentRecords,
  renewalNoticeDeliveries,
  stripeEvents,
  stripeSubscriptions,
  users,
} from '@/db/schema';
import {
  CHECKOUT_DISCLOSURE_REGISTRY,
  resolveCheckoutDisclosure,
} from '@/lib/checkout-disclosures';
import { createContainer } from '@/lib/container';
import { env } from '@/lib/env';
import { createCheckoutRenewalTerms } from '@/lib/pricing-data';
import { STRIPE_API_VERSION } from '@/lib/stripe-api-version';
import { processStripeWebhook } from '@/src/adapters/controllers/stripe-webhook-controller';
import {
  NobleSha256Hasher,
  StripePaymentGateway,
} from '@/src/adapters/gateways';
import { FakeStripeCheckoutClient } from '@/src/adapters/gateways/stripe/test-helpers/fake-stripe-checkout-client';
import { DrizzleRenewalConsentRecordRepository } from '@/src/adapters/repositories/drizzle-renewal-consent-record-repository';
import { DrizzleRenewalNoticeDeliveryRepository } from '@/src/adapters/repositories/drizzle-renewal-notice-delivery-repository';
import { DrizzleStripeCustomerRepository } from '@/src/adapters/repositories/drizzle-stripe-customer-repository';
import { DrizzleSubscriptionRepository } from '@/src/adapters/repositories/drizzle-subscription-repository';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakeRateLimiter,
  FakeTransactionalEmailGateway,
} from '@/src/application/test-helpers/fakes';
import { DAY_MS, MS_PER_SECOND } from '@/src/domain/services';
import {
  type CleanupState,
  createAuthGateway,
  createUser,
  type IntegrationDb,
} from './helpers';

const priceIds = {
  monthly: 'price_original_monthly',
  annual: 'price_original_annual',
};
const secret = 'whsec_offline_checkout_consent';
const sdk = new Stripe('sk_test_signature_only', {
  apiVersion: STRIPE_API_VERSION,
});
const hasher = new NobleSha256Hasher();
const acceptedAt = new Date('2026-12-26T12:00:00Z');
const start = acceptedAt.getTime() / MS_PER_SECOND;
const trialEnd = new Date('2027-01-02T12:01:00Z');
const historicalEnd = new Date(acceptedAt.getTime() + 7 * DAY_MS);
const observedAt = new Date(acceptedAt.getTime() + 2 * MS_PER_SECOND);
const seconds = (instant: Date) => instant.getTime() / MS_PER_SECOND;

class OfflineCheckoutStripe extends FakeStripeCheckoutClient {
  override readonly webhooks = sdk.webhooks;
}

class InterruptedOutbox extends DrizzleRenewalNoticeDeliveryRepository {
  override async saveQueued(): Promise<never> {
    throw new Error('Interrupted before queueing');
  }
}

export async function cleanCheckoutEvidence(
  db: IntegrationDb,
  sessions: string[],
) {
  if (!sessions.length) return;
  const condition = inArray(renewalConsentRecords.checkoutSessionId, sessions);
  const consents = db
    .select({ id: renewalConsentRecords.id })
    .from(renewalConsentRecords)
    .where(condition);
  await db
    .delete(renewalNoticeDeliveries)
    .where(inArray(renewalNoticeDeliveries.consentRecordId, consents));
  await db.delete(renewalConsentRecords).where(condition);
  sessions.length = 0;
}

export async function checkoutFixture(
  db: IntegrationDb,
  cleanup: CleanupState,
  sessions: string[],
  options: {
    plan?: 'monthly' | 'annual';
    offer?: 'paid' | 'dated_trial' | 'undated_trial' | 'inline';
    metadata?: Record<string, string> | null;
    missingUser?: boolean;
    foreignOwner?: boolean;
    eventTime?: number;
    sessionReferences?: 'expanded' | 'different_customer';
    status?: string;
  } = {},
) {
  const user = await createUser(db, cleanup);
  const userId = options.missingUser ? randomUUID() : user.id;
  const sessionId = `cs_${randomUUID().replaceAll('-', '')}`;
  const customerId = `cus_${randomUUID()}`;
  const subscriptionId = `sub_${randomUUID()}`;
  const eventId = `evt_${randomUUID()}`;
  const secondEventId = `evt_${randomUUID()}`;
  sessions.push(sessionId);
  cleanup.stripeEventIds.push(eventId, secondEventId);
  const plan = options.plan ?? 'monthly';
  const offer = options.offer ?? 'paid';
  const trialEndsAt =
    offer === 'dated_trial'
      ? trialEnd
      : offer === 'undated_trial'
        ? historicalEnd
        : null;
  const deadline =
    trialEndsAt ??
    new Date(
      plan === 'monthly' ? '2027-01-26T12:00:00Z' : '2027-12-26T12:00:00Z',
    );
  const terms = createCheckoutRenewalTerms(
    plan,
    offer === 'dated_trial' ? trialEnd : null,
  );
  const version = offer === 'inline' ? '2026-09-16' : terms.disclosureVersion;
  const text =
    offer === 'inline'
      ? CHECKOUT_DISCLOSURE_REGISTRY[version]?.[plan].standard
      : offer === 'undated_trial'
        ? CHECKOUT_DISCLOSURE_REGISTRY[version]?.[plan].trial
        : terms.disclosureSnapshot;
  if (!text) throw new Error('Missing disclosure fixture');
  const metadata =
    options.metadata === null
      ? {}
      : {
          checkout_variant:
            offer === 'dated_trial'
              ? 'dated_trial'
              : offer === 'undated_trial'
                ? 'trial:7'
                : 'standard',
          ...(offer === 'dated_trial'
            ? { renewal_trial_end: String(seconds(trialEnd)) }
            : {}),
          renewal_user_id: userId,
          renewal_plan: plan,
          renewal_currency: terms.currency,
          renewal_frequency: terms.frequency,
          renewal_amount_cents: String(terms.amountCents),
          renewal_terms_version: terms.termsVersion,
          renewal_terms_hash: terms.termsHash,
          renewal_cancellation_method: terms.cancellationMethod,
          renewal_disclosure_version: version,
          ...(offer === 'inline'
            ? { renewal_disclosure_snapshot: text }
            : { renewal_disclosure_hash: hasher.hash(text) }),
          ...options.metadata,
        };
  const session = {
    id: sessionId,
    mode: 'subscription',
    customer: customerId,
    subscription: subscriptionId,
    client_reference_id: userId,
    consent:
      options.metadata === null ? null : { terms_of_service: 'accepted' },
    metadata,
  };
  const stripe = new OfflineCheckoutStripe(() => observedAt.getTime());
  stripe.seedCustomer({ user_id: userId }, { id: customerId });
  const item = {
    price: { id: priceIds[plan] },
    current_period_start: start,
    current_period_end: seconds(deadline),
  };
  const subscription = {
    id: subscriptionId,
    customer: customerId,
    status: options.status ?? (trialEndsAt ? 'trialing' : 'active'),
    start_date: start,
    billing_cycle_anchor: trialEndsAt ? seconds(trialEndsAt) : start,
    cancel_at_period_end: false,
    trial_start: trialEndsAt ? start : null,
    trial_end: trialEndsAt ? seconds(trialEndsAt) : null,
    metadata: {
      user_id: userId,
      ...(offer === 'dated_trial'
        ? { offered_trial_end: String(seconds(trialEnd)) }
        : {}),
      ...(options.foreignOwner ? { e2e_owner: 'another-test-owner' } : {}),
    },
    payment_settings: { payment_method_types: ['card'] },
    items: { data: [item] },
  };
  stripe.seedSubscription(subscription);
  const alerts = new FakeOperationalAlerts();
  const email = new FakeTransactionalEmailGateway({ configured: true });
  const logger = new FakeLogger();
  const event = {
    id: eventId,
    object: 'event',
    type: 'checkout.session.completed',
    created: options.eventTime ?? start,
    data: {
      object: {
        ...session,
        ...(options.sessionReferences === 'expanded'
          ? {
              customer: { id: customerId },
              subscription: { id: subscriptionId },
            }
          : {}),
        ...(options.sessionReferences === 'different_customer'
          ? { customer: `cus_${randomUUID()}` }
          : {}),
      },
    },
  };
  const syncSuccess = () =>
    syncCheckoutSuccess(
      { sessionId },
      {
        authGateway: createAuthGateway(user),
        subscriptionVersions: new DrizzleSubscriptionRepository(db, priceIds),
        rateLimiter: new FakeRateLimiter(),
        getClerkAuth: async () => ({
          userId:
            (
              await db.query.users.findFirst({
                where: eq(users.id, user.id),
                columns: { clerkUserId: true },
              })
            )?.clerkUserId ?? null,
          redirectToSignIn: () => {
            throw new Error('Unexpected sign-in redirect');
          },
        }),
        logger,
        stripe: {
          checkout: { sessions: { retrieve: async () => session } },
          subscriptions: { retrieve: async () => subscription },
        },
        priceIds,
        appUrl: 'https://example.com',
        transaction: (fn) =>
          db.transaction((tx) =>
            fn({
              subscriptions: new DrizzleSubscriptionRepository(tx, priceIds),
              stripeCustomers: new DrizzleStripeCustomerRepository(tx),
            }),
          ),
      },
      () => {
        throw new Error('Unexpected checkout redirect');
      },
    );
  type DeliveryOptions = {
    database?: IntegrationDb;
    readerUnavailable?: boolean;
    interruptQueue?: boolean;
    beforeLookup?: () => Promise<void>;
    invalidSignature?: boolean;
    subscriptionFirst?: boolean;
    anotherEvent?: boolean;
    afterRenewal?: boolean;
    now?: Date;
  };
  async function deliver(input: DeliveryOptions = {}) {
    const database = input.database ?? db;
    const now = () => input.now ?? observedAt;
    const id = input.subscriptionFirst
      ? `evt_${randomUUID()}`
      : input.anotherEvent
        ? secondEventId
        : eventId;
    if (input.subscriptionFirst) cleanup.stripeEventIds.push(id);
    const rawBody = JSON.stringify(
      input.subscriptionFirst
        ? {
            ...event,
            id,
            type: 'customer.subscription.created',
            data: { object: subscription },
          }
        : { ...event, id },
    );
    const signature = sdk.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret: input.invalidSignature ? 'whsec_other' : secret,
    });
    if (input.afterRenewal) {
      const seed = stripe.subscriptions.seeded[0];
      if (!seed) throw new Error('Missing subscription');
      const renewed = {
        ...item,
        current_period_start: item.current_period_end,
        current_period_end:
          item.current_period_end + (31 * DAY_MS) / MS_PER_SECOND,
      };
      seed.items = { data: [renewed] };
      seed.status = 'active';
    }
    class ObservedConsentRepository extends DrizzleRenewalConsentRecordRepository {
      override async findBySource(
        source: Parameters<
          DrizzleRenewalConsentRecordRepository['findBySource']
        >[0],
      ) {
        await input.beforeLookup?.();
        return super.findBySource(source);
      }
    }
    const deps = createContainer({
      primitives: {
        db: database,
        now,
        env: {
          ...env,
          NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY: priceIds.monthly,
          NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL: priceIds.annual,
        },
      },
      gateways: {
        createPaymentGateway: () =>
          new StripePaymentGateway({
            stripe,
            priceIds,
            logger,
            operationalAlerts: alerts,
            webhookSecret: secret,
            webhookE2EOwner: 'local-test',
            sha256Hasher: hasher,
            resolveCheckoutDisclosure: input.readerUnavailable
              ? () => null
              : resolveCheckoutDisclosure,
          }),
        createTransactionalEmailGateway: () => email,
        createOperationalAlerts: () => alerts,
      },
      repositories: {
        ...(input.beforeLookup
          ? {
              createRenewalConsentRecordRepository: (tx) =>
                new ObservedConsentRepository(tx ?? database, now),
            }
          : {}),
        ...(input.interruptQueue
          ? {
              createRenewalNoticeDeliveryRepository: (tx) =>
                new InterruptedOutbox(tx ?? database, hasher, now),
            }
          : {}),
      },
    }).createStripeWebhookDeps();
    await processStripeWebhook({ ...deps, logger }, { rawBody, signature });
  }
  const read = async () => {
    const consents = await db
      .select()
      .from(renewalConsentRecords)
      .where(eq(renewalConsentRecords.checkoutSessionId, sessionId));
    const deliveries = await db
      .select()
      .from(renewalNoticeDeliveries)
      .where(
        inArray(
          renewalNoticeDeliveries.consentRecordId,
          consents.map(({ id }) => id),
        ),
      );
    const stored = await db.query.stripeSubscriptions.findFirst({
      where: eq(stripeSubscriptions.userId, userId),
    });
    const recorded = await db.query.stripeEvents.findFirst({
      where: eq(stripeEvents.id, eventId),
    });
    return { consents, deliveries, stored, recorded };
  };
  return {
    deliver,
    syncSuccess,
    read,
    acceptedAt,
    deadline,
    observedAt,
    trialEndsAt,
    user,
    subscriptionId,
    customerId,
    sessionId,
    eventId,
    terms,
    text,
    version,
    email,
    alerts,
    logger,
    stripe,
  };
}
