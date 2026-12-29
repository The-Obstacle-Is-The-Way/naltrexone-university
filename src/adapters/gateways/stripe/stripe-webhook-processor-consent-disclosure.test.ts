import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_DISCLOSURE_REGISTRY,
  resolveCheckoutDisclosure,
} from '@/lib/checkout-disclosures';
import { NobleSha256Hasher } from '@/src/adapters/gateways/noble-sha256-hasher';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { processStripeWebhookEvent } from './stripe-webhook-processor';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

const appUserId = crypto.randomUUID();
const priceIds = { monthly: 'price_monthly', annual: 'price_annual' } as const;
const sha256Hasher = new NobleSha256Hasher();

// DEBT-414 F15: a session carries a registered consent text by disclosure
// version and SHA-256 instead of verbatim. The production registry supplies it.
const REGISTERED_VERSION = '2026-09-16';

const start = 1_775_649_600;
const day = 86_400;
const originalEnd = start + 30 * day;
const trialEnd = start + 7 * day;

function registeredText(
  plan: 'monthly' | 'annual',
  hasTrial: boolean,
  version = REGISTERED_VERSION,
) {
  const entry = CHECKOUT_DISCLOSURE_REGISTRY[version]?.[plan];
  if (!entry) throw new Error('Expected a registered consent text.');
  return hasTrial ? entry.trial : entry.standard;
}

const verbatimMetadata = {
  checkout_variant: 'standard',
  renewal_user_id: appUserId,
  renewal_plan: 'monthly',
  renewal_amount_cents: '2900',
  renewal_currency: 'usd',
  renewal_frequency: 'month',
  renewal_disclosure_snapshot:
    '$29 is charged when Pro Monthly starts and it renews automatically every month until canceled. Cancel before the next billing date from the Billing page in the app, or contact support@addictionboards.com. By selecting Subscribe Monthly, you authorize recurring monthly charges.',
  renewal_disclosure_version: '2026-08-05',
  renewal_terms_version: '2026-08-05',
  renewal_terms_hash:
    'e6914e723d963b5342dee652c342fb1f748fa5fcfa8067c8d5cf79248c732eb8',
  renewal_cancellation_method:
    'Billing page in the app or support@addictionboards.com',
};

function processConsentCheckout(
  sessionId: string,
  metadata: Record<string, string>,
  logger: FakeLogger = new FakeLogger(),
  plan: 'monthly' | 'annual' = 'monthly',
  options: {
    resolve?: typeof resolveCheckoutDisclosure;
    periodStart?: number | null;
    periodEnd?: number;
    trial?: { start: number | null; end: number | null } | null;
    session?: Record<string, unknown>;
    wrongRetrievedId?: boolean;
    acceptedAt?: number;
    status?: string;
    extraItem?: boolean;
  } = {},
) {
  const stripe = new FakeStripeCheckoutClient();
  const trial =
    options.trial === undefined && metadata.checkout_variant === 'trial:7'
      ? { start, end: trialEnd }
      : options.trial;
  const item = {
    ...(options.periodStart === null
      ? {}
      : { current_period_start: options.periodStart ?? start }),
    current_period_end: options.periodEnd ?? originalEnd,
    price: { id: priceIds[plan] },
  };
  stripe.setWebhookEvent({
    id: `evt_${sessionId}`,
    type: 'checkout.session.completed',
    created: options.acceptedAt ?? start,
    data: {
      object: {
        id: sessionId,
        mode: 'subscription',
        customer: 'cus_123',
        client_reference_id: appUserId,
        subscription: 'sub_123',
        consent: { terms_of_service: 'accepted' },
        metadata,
        ...options.session,
      },
    },
  });
  stripe.seedSubscription({
    id: 'sub_123',
    customer: 'cus_123',
    status: options.status ?? 'active',
    trial_start: trial?.start ?? null,
    trial_end: trial?.end ?? null,
    cancel_at_period_end: false,
    start_date: start,
    billing_cycle_anchor: start,
    metadata: { user_id: appUserId },
    items: {
      data: options.extraItem
        ? [item, { ...item, price: { id: priceIds.annual } }]
        : [item],
    },
  });
  if (options.wrongRetrievedId) {
    stripe.setSubscriptionRetrieveOverride((row) => ({
      ...row,
      id: 'sub_other',
    }));
  }
  return processStripeWebhookEvent({
    stripe,
    webhookSecret: 'whsec_test',
    rawBody: '{}',
    signature: 'sig_test',
    priceIds,
    logger,
    resolveCheckoutDisclosure: options.resolve ?? resolveCheckoutDisclosure,
    sha256Hasher,
  });
}

// A consent text longer than Stripe's 500-character metadata limit travels as
// its disclosure version and SHA-256; the webhook rebuilds and verifies it.
describe('processStripeWebhookEvent hash-carried consent text', () => {
  const { renewal_disclosure_snapshot: _verbatim, ...withoutText } =
    verbatimMetadata;
  const hashCarried = {
    ...withoutText,
    renewal_terms_version: '2026-08-09',
    renewal_terms_hash:
      'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f',
    renewal_disclosure_version: REGISTERED_VERSION,
    renewal_disclosure_hash: sha256Hasher.hash(
      registeredText('monthly', false),
    ),
  };

  it.each([
    { plan: 'monthly', frequency: 'month', hasTrial: false },
    { plan: 'monthly', frequency: 'month', hasTrial: true },
    { plan: 'annual', frequency: 'year', hasTrial: false },
    { plan: 'annual', frequency: 'year', hasTrial: true },
  ] as const)(
    'records the registered $plan text the hash verifies (trial: $hasTrial)',
    async ({ plan, frequency, hasTrial }) => {
      const text = registeredText(plan, hasTrial);

      await expect(
        processConsentCheckout(
          'cs_checkout_hashed',
          {
            ...hashCarried,
            checkout_variant: hasTrial ? 'trial:7' : 'standard',
            renewal_plan: plan,
            renewal_frequency: frequency,
            renewal_amount_cents: plan === 'annual' ? '19900' : '2900',
            renewal_disclosure_hash: sha256Hasher.hash(text),
          },
          new FakeLogger(),
          plan,
        ),
      ).resolves.toMatchObject({
        completedSubscriptionCheckout: {
          consent: {
            kind: 'verified',
            evidence: {
              checkoutSessionId: 'cs_checkout_hashed',
              disclosureSnapshot: text,
              disclosureVersion: REGISTERED_VERSION,
              trialEndsAt: hasTrial ? new Date(trialEnd * 1000) : null,
              cancellationDeadline: new Date(
                (hasTrial ? trialEnd : originalEnd) * 1000,
              ),
            },
          },
        },
      });
    },
  );

  it('recognizes hash-only paid evidence with expanded references without a warning', async () => {
    const version = '2026-09-28.2';
    const logger = new FakeLogger();
    const result = await processConsentCheckout(
      'cs_paid_expanded',
      {
        ...hashCarried,
        renewal_disclosure_version: version,
        renewal_disclosure_hash: sha256Hasher.hash(
          registeredText('monthly', false, version),
        ),
      },
      logger,
      'monthly',
      {
        session: {
          customer: { id: 'cus_123' },
          subscription: { id: 'sub_123' },
        },
      },
    );
    expect(result.completedSubscriptionCheckout?.consent.kind).toBe('verified');
    expect(logger.warnCalls).toEqual([]);
  });

  it.each([
    ['different retrieved subscription', {}, { wrongRetrievedId: true }],
    ['different plan', { renewal_plan: 'annual' }, {}],
    ['different frequency', { renewal_frequency: 'year' }, {}],
  ] as const)(
    'reports an identity mismatch for a %s',
    async (_name, change, options) => {
      const result = await processConsentCheckout(
        'cs_identity',
        { ...hashCarried, ...change },
        new FakeLogger(),
        'monthly',
        options,
      );
      expect(result.completedSubscriptionCheckout?.consent).toEqual({
        kind: 'unusable',
        datedTrial: false,
        reason: 'consent_identity_mismatch',
      });
    },
  );

  it('does not hash a missing registry entry as the string null', async () => {
    const result = await processConsentCheckout('cs_unknown', {
      ...hashCarried,
      renewal_disclosure_version: 'never-registered',
      renewal_disclosure_hash: sha256Hasher.hash('null'),
    });
    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'unusable',
      reason: 'consent_disclosure_unverified',
    });
  });

  it('does not assign a zero event time to an agreement', async () => {
    const result = await processConsentCheckout(
      'cs_undated',
      hashCarried,
      new FakeLogger(),
      'monthly',
      { acceptedAt: 0 },
    );
    expect(result.occurredAt).toBeUndefined();
    expect(result.completedSubscriptionCheckout?.consent.kind).toBe('unusable');
  });

  it.each([
    {
      metadata: { renewal_plan: 'monthly' },
      reason: 'consent_evidence_invalid',
    },
    {
      metadata: { checkout_variant: 'standard' },
      reason: 'consent_marker_missing',
    },
  ])(
    'distinguishes missing and incomplete evidence without a checkbox ($reason)',
    async ({ metadata, reason }) => {
      const result = await processConsentCheckout(
        'cs_no_checkbox',
        { ...metadata },
        new FakeLogger(),
        'monthly',
        { session: { consent: null } },
      );
      expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
        kind: 'unusable',
        reason,
      });
    },
  );

  it.each(['', 42])(
    'uses no Session ID when it is invalid (%s)',
    async (id) => {
      const result = await processConsentCheckout(
        'cs_invalid',
        hashCarried,
        new FakeLogger(),
        'monthly',
        { session: { id } },
      );
      expect(result.completedSubscriptionCheckout).toMatchObject({
        sessionId: null,
        consent: { kind: 'unusable', reason: 'consent_evidence_invalid' },
      });
    },
  );

  it('withholds the sweep and warns when the Session has the wrong mode', async () => {
    const logger = new FakeLogger();
    const result = await processConsentCheckout(
      'cs_payment',
      hashCarried,
      logger,
      'monthly',
      { session: { mode: 'payment' } },
    );
    expect(result.completedSubscriptionCheckout?.externalCustomerId).toBeNull();
    expect(logger.warnCalls).toEqual([
      {
        context: {
          eventId: 'evt_cs_payment',
          type: 'checkout.session.completed',
          sessionId: 'cs_payment',
          reason: 'consent_evidence_invalid',
        },
        msg: 'Stripe subscription Checkout completed without usable consent evidence',
      },
    ]);
  });

  it('still records a text carried verbatim', async () => {
    await expect(
      processConsentCheckout('cs_checkout_verbatim', verbatimMetadata),
    ).resolves.toMatchObject({
      completedSubscriptionCheckout: {
        consent: {
          kind: 'verified',
          evidence: {
            disclosureSnapshot: verbatimMetadata.renewal_disclosure_snapshot,
          },
        },
      },
    });
  });

  it.each([
    {
      name: 'the inline snapshot is different',
      metadata: {
        ...verbatimMetadata,
        renewal_disclosure_snapshot: 'Different.',
      },
    },
    {
      name: 'an inline snapshot claims a different version',
      metadata: {
        ...verbatimMetadata,
        renewal_disclosure_version: REGISTERED_VERSION,
      },
    },
    {
      name: 'an unregistered inline snapshot claims the current paid offer',
      metadata: {
        ...verbatimMetadata,
        renewal_disclosure_version: '2026-09-28.2',
        renewal_terms_version: hashCarried.renewal_terms_version,
        renewal_terms_hash: hashCarried.renewal_terms_hash,
      },
    },
    {
      name: 'even an exact inline snapshot belongs to a hash-only version',
      metadata: {
        ...verbatimMetadata,
        renewal_disclosure_version: '2026-09-28.2',
        renewal_terms_version: hashCarried.renewal_terms_version,
        renewal_terms_hash: hashCarried.renewal_terms_hash,
        renewal_disclosure_snapshot: registeredText(
          'monthly',
          false,
          '2026-09-28.2',
        ),
      },
    },
    {
      name: 'the hash does not match the registered text',
      metadata: {
        ...hashCarried,
        renewal_disclosure_hash: sha256Hasher.hash('Other text.'),
      },
    },
    {
      name: 'the version has no registered text',
      metadata: { ...hashCarried, renewal_disclosure_version: '2026-01-01' },
    },
    {
      name: 'the hash is of the text for the other checkout variant',
      metadata: { ...hashCarried, checkout_variant: 'trial:7' },
    },
    {
      name: 'the hash is of the text for the other plan',
      metadata: {
        ...hashCarried,
        renewal_disclosure_hash: sha256Hasher.hash(
          registeredText('annual', false),
        ),
      },
    },
  ])('records no consent and warns when $name', async ({ metadata }) => {
    const logger = new FakeLogger();

    const result = await processConsentCheckout(
      'cs_checkout_unverified',
      metadata,
      logger,
    );

    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'unusable',
      datedTrial: false,
    });
    expect(logger.warnCalls).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          sessionId: 'cs_checkout_unverified',
          reason: 'consent_disclosure_unverified',
        }),
      }),
    ]);
  });

  it.each([
    ['amount', { renewal_amount_cents: '19900' }],
    ['Terms hash', { renewal_terms_hash: 'a'.repeat(64) }],
    ['Terms version', { renewal_terms_version: '2026-08-05' }],
    ['cancellation method', { renewal_cancellation_method: 'Phone' }],
  ] as const)(
    'refuses a valid paid text hash with the wrong %s',
    async (_name, change) => {
      const version = '2026-09-28.2';
      const result = await processConsentCheckout('cs_wrong_terms', {
        ...hashCarried,
        renewal_disclosure_version: version,
        renewal_disclosure_hash: sha256Hasher.hash(
          registeredText('monthly', false, version),
        ),
        ...change,
      });
      expect(result.subscriptionUpdate?.status).toBe('active');
      expect(result.completedSubscriptionCheckout?.consent).toEqual({
        kind: 'unusable',
        datedTrial: false,
        reason: 'consent_disclosure_unverified',
      });
    },
  );

  it('keeps signed fields for comparison only when a later paid period obscures the original deadline', async () => {
    const result = await processConsentCheckout(
      'cs_later_period',
      hashCarried,
      new FakeLogger(),
      'monthly',
      { periodStart: originalEnd, periodEnd: originalEnd + 30 * day },
    );
    const consent = result.completedSubscriptionCheckout?.consent;
    expect(consent).toMatchObject({
      kind: 'unusable',
      datedTrial: false,
      reason: 'consent_paid_period_advanced',
      currentPeriodStart: new Date(originalEnd * 1000),
      offer: {
        checkoutSessionId: 'cs_later_period',
        acceptedAt: new Date(start * 1000),
        amountCents: 2900,
        trialEndsAt: null,
        disclosureSnapshot: registeredText('monthly', false),
      },
    });
    expect(consent).not.toHaveProperty('offer.cancellationDeadline');
  });

  it.each([
    ['no period start', { periodStart: null }],
    ['a nonintegral later start', { periodStart: start + 0.5 }],
    ['a start past the period', { periodStart: originalEnd + 1 }],
    ['a start at the end', { periodStart: originalEnd }],
    [
      'a later start at acceptance',
      { periodStart: start + 1, acceptedAt: start + 1 },
    ],
    ['an earlier start', { periodStart: start - 1 }],
    ['another item on the subscription', { extraItem: true }],
    ['a non-integer timestamp', { acceptedAt: start + 0.5 }],
    ['a timestamp outside the Date range', { acceptedAt: 9_000_000_000_000 }],
    ['an acceptance before service', { acceptedAt: start - 1 }],
    ['an acceptance on the next boundary', { acceptedAt: originalEnd }],
    ['a trial start alone', { trial: { start, end: null } }],
    ['a trial end alone', { trial: { start: null, end: trialEnd } }],
    ['trial dates on a paid offer', { trial: { start, end: trialEnd } }],
    ['a trial status on a paid offer', { status: 'trialing' }],
  ] as const)('refuses a paid deadline with %s', async (_name, period) => {
    const result = await processConsentCheckout(
      'cs_wrong_period',
      hashCarried,
      new FakeLogger(),
      'monthly',
      period,
    );
    expect(result.completedSubscriptionCheckout?.consent).toEqual({
      kind: 'unusable',
      datedTrial: false,
      reason: 'consent_period_unverified',
    });
  });

  it.each([
    ['missing trial', null],
    ['missing end', { start, end: null }],
    ['changed start', { start: start - 1, end: trialEnd - 1 }],
    ['short trial', { start, end: trialEnd - 1 }],
    ['extended trial', { start, end: trialEnd + 1 }],
  ] as const)(
    'refuses to infer a historical trial with %s',
    async (_name, trial) => {
      const result = await processConsentCheckout(
        'cs_wrong_trial',
        {
          ...hashCarried,
          checkout_variant: 'trial:7',
          renewal_disclosure_hash: sha256Hasher.hash(
            registeredText('monthly', true),
          ),
        },
        new FakeLogger(),
        'monthly',
        { trial },
      );
      expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
        kind: 'unusable',
        datedTrial: false,
        reason: 'consent_period_unverified',
      });
    },
  );

  it('requires the actual historical trial variant even with the right duration and text', async () => {
    const result = await processConsentCheckout(
      'cs_invalid_variant',
      {
        ...hashCarried,
        checkout_variant: 'trial:14',
        renewal_disclosure_hash: sha256Hasher.hash(
          registeredText('monthly', true),
        ),
      },
      new FakeLogger(),
      'monthly',
      { trial: { start, end: trialEnd } },
    );
    expect(result.completedSubscriptionCheckout?.consent.kind).toBe('unusable');
  });

  it.each([start - 1, trialEnd])(
    'refuses an acceptance outside the historical trial (%i)',
    async (acceptedAt) => {
      const result = await processConsentCheckout(
        'cs_bad_time',
        {
          ...hashCarried,
          checkout_variant: 'trial:7',
          renewal_disclosure_hash: sha256Hasher.hash(
            registeredText('monthly', true),
          ),
        },
        new FakeLogger(),
        'monthly',
        { acceptedAt },
      );
      expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
        kind: 'unusable',
        reason: 'consent_period_unverified',
      });
    },
  );

  it('keeps an original seven-day deadline on a converted historical trial', async () => {
    const result = await processConsentCheckout(
      'cs_old_trial',
      {
        ...hashCarried,
        checkout_variant: 'trial:7',
        renewal_disclosure_hash: sha256Hasher.hash(
          registeredText('monthly', true),
        ),
      },
      new FakeLogger(),
      'monthly',
      {
        periodStart: trialEnd,
        periodEnd: trialEnd + 30 * day,
        resolve: (query) => {
          expect(query).toMatchObject({
            variant: 'undated_trial',
            plan: 'monthly',
            disclosureVersion: REGISTERED_VERSION,
            inline: false,
            terms: { amountCents: 2900, termsVersion: '2026-08-09' },
          });
          return resolveCheckoutDisclosure(query);
        },
      },
    );
    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'verified',
      evidence: {
        trialEndsAt: new Date(trialEnd * 1000),
        cancellationDeadline: new Date(trialEnd * 1000),
      },
    });
  });

  it.each([
    {
      name: 'carries both the text and a hash',
      metadata: {
        ...verbatimMetadata,
        renewal_disclosure_hash: sha256Hasher.hash(
          verbatimMetadata.renewal_disclosure_snapshot,
        ),
      },
    },
    {
      name: 'carries neither the text nor a hash',
      metadata: withoutText,
    },
    {
      name: 'carries a hash that is not a SHA-256 digest',
      metadata: { ...hashCarried, renewal_disclosure_hash: 'not-a-digest' },
    },
  ])('rejects consent evidence that $name', async ({ metadata }) => {
    const logger = new FakeLogger();

    const result = await processConsentCheckout(
      'cs_checkout_ambiguous',
      metadata,
      logger,
    );

    expect(result.completedSubscriptionCheckout?.consent).toMatchObject({
      kind: 'unusable',
      datedTrial: false,
    });
    expect(logger.warnCalls).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({
          reason: 'consent_evidence_invalid',
        }),
      }),
    ]);
  });
});
