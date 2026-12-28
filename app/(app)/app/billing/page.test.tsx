// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as requestBoundary from '@/app/(app)/app/request-boundary';
import type { SubscriptionRepository } from '@/src/application/ports/repositories';
import {
  FakeAuthGateway,
  FakeSubscriptionRepository,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import {
  CheckTrialCardSetupUseCase,
  CheckTrialSavedCardUseCase,
} from '@/src/application/use-cases';
import { createSubscription, createUser } from '@/src/domain/test-helpers';
import {
  findButtonByText,
  findElementByText,
  findHeadingByText,
  parseHtml,
} from '@/tests/shared/dom-helpers';
import { createDeferred } from '@/tests/test-helpers/create-deferred';

const fixtureUser1Id = crypto.randomUUID();

type Page = typeof import('./page');
let BillingPage: Page['default'];
let BillingPageView: Page['BillingPageView'];
let BillingContent: Page['BillingContent'];
let loadBillingData: Page['loadBillingData'];

beforeAll(async () => {
  ({
    default: BillingPage,
    BillingPageView,
    BillingContent,
    loadBillingData,
  } = await import('./page'));
});

// BUG-308 and DEBT-414 F19b: the card checks over the maintained fakes, with no card.
function checkTrialCards(subscriptionRepository: SubscriptionRepository) {
  const operations = new FakeTrialPaymentMethodSetupOperationRepository();
  return {
    checkTrialSavedCardUseCase: new CheckTrialSavedCardUseCase(
      subscriptionRepository,
      operations,
    ),
    checkTrialCardSetupUseCase: new CheckTrialCardSetupUseCase(
      subscriptionRepository,
      operations,
    ),
  };
}

describe('app/(app)/app/billing/page', () => {
  describe('loadBillingData', () => {
    it('loads the subscription for the current user', async () => {
      const user = createUser({ id: fixtureUser1Id });

      const authGateway = new FakeAuthGateway(user);
      const subscriptionRepository = new FakeSubscriptionRepository([
        createSubscription({ userId: user.id }),
      ]);

      await expect(
        loadBillingData({
          authGateway,
          subscriptionRepository,
          ...checkTrialCards(subscriptionRepository),
        }),
      ).resolves.toMatchObject({
        userId: user.id,
        subscription: { status: 'active', plan: 'monthly' },
      });
    });
  });

  describe('BillingPage', () => {
    afterEach(() => vi.restoreAllMocks());

    it('renders the no-subscription view when subscription is null', async () => {
      const user = createUser({ id: fixtureUser1Id });

      const authGateway = new FakeAuthGateway(user);
      const subscriptionRepository = new FakeSubscriptionRepository();

      const element = await BillingPage({
        deps: {
          authGateway,
          subscriptionRepository,
          ...checkTrialCards(subscriptionRepository),
        },
      });
      const html = renderToStaticMarkup(element);

      expect(html).toContain('No subscription found');
      expect(html).not.toContain('Manage in Stripe');
      expect(html).not.toContain('Cancel subscription');
      expect(html).toContain('mailto:support@addictionboards.com');
    });

    async function renderSubscriber(
      overrides: Parameters<typeof createSubscription>[0],
      error?: string,
    ) {
      const user = createUser({ id: fixtureUser1Id });
      const subscriptionRepository = new FakeSubscriptionRepository([
        {
          subscription: createSubscription({
            userId: user.id,
            currentPeriodEnd: new Date('2099-02-01T00:00:00Z'),
            ...overrides,
          }),
          externalSubscriptionId: 'sub_server_only',
        },
      ]);
      const element = await BillingPage({
        deps: {
          authGateway: new FakeAuthGateway(user),
          subscriptionRepository,
          ...checkTrialCards(subscriptionRepository),
        },
        searchParams: Promise.resolve(error ? { error } : {}),
      });
      return parseHtml(renderToStaticMarkup(element));
    }

    it('offers separate management and cancellation forms and an email link for trial and paid subscribers', async () => {
      for (const status of ['inTrial', 'active', 'pastDue'] as const) {
        const doc = await renderSubscriber({ status });
        const manage = findButtonByText(doc, 'Manage in Stripe')?.closest(
          'form',
        );
        const cancel = findButtonByText(doc, 'Cancel subscription')?.closest(
          'form',
        );
        expect(
          manage?.querySelector('input[name="idempotencyKey"]'),
        ).toBeTruthy();
        expect(cancel).toBeTruthy();
        expect(cancel).not.toBe(manage);
        expect(cancel?.querySelectorAll('input')).toHaveLength(0);
        expect(doc.body.innerHTML).not.toContain('sub_server_only');
        expect(doc.body.textContent).toContain(
          'Review and confirm cancellation in Stripe.',
        );
        expect(
          doc.querySelector('a[href="mailto:support@addictionboards.com"]')
            ?.textContent,
        ).toBe('support@addictionboards.com');
      }
    });

    it.each([
      { cancelAtPeriodEnd: true },
      { status: 'inTrial', cancelAtPeriodEnd: true },
      { status: 'canceled' },
      { status: 'paused' },
      { currentPeriodEnd: new Date('2020-01-01T00:00:00Z') },
    ] as const)(
      'omits direct review for an ending or ineligible subscription %#',
      async (options) => {
        const doc = await renderSubscriber(options);
        expect(findButtonByText(doc, 'Cancel subscription')).toBeNull();
        expect(findButtonByText(doc, 'Manage in Stripe')).not.toBeNull();
        expect(
          doc.querySelector('a[href="mailto:support@addictionboards.com"]'),
        ).not.toBeNull();
      },
    );

    it('keeps management and email available when a cancellation review cannot open', async () => {
      const doc = await renderSubscriber(
        { status: 'active' },
        'cancellation_failed',
      );
      expect(doc.querySelector('[role="alert"]')?.textContent).toContain(
        "couldn't open cancellation review",
      );
      expect(findButtonByText(doc, 'Manage in Stripe')).not.toBeNull();
      expect(
        doc.querySelector('a[href="mailto:support@addictionboards.com"]'),
      ).not.toBeNull();
      expect(doc.body.textContent).not.toContain('Cancellation scheduled');
    });

    it('renders an error banner when redirected back with portal_failed', async () => {
      const user = createUser({ id: fixtureUser1Id });

      const authGateway = new FakeAuthGateway(user);
      const subscriptionRepository = new FakeSubscriptionRepository([
        createSubscription({ userId: user.id }),
      ]);

      const element = await BillingPage({
        deps: {
          authGateway,
          subscriptionRepository,
          ...checkTrialCards(subscriptionRepository),
        },
        searchParams: Promise.resolve({ error: 'portal_failed' }),
      });
      const html = renderToStaticMarkup(element);

      expect(html).toContain('open the billing portal. Please try again.');
      expect(html).toContain('Manage in Stripe');
    });

    // DEBT-414 F03b: the add-card action returns here when it cannot open
    // Stripe, including when the terms changed after they were displayed.
    it('renders the add-card error when redirected back with trial_payment_method_failed', async () => {
      const user = createUser({ id: fixtureUser1Id });

      const authGateway = new FakeAuthGateway(user);
      const subscriptionRepository = new FakeSubscriptionRepository([
        createSubscription({ userId: user.id, status: 'inTrial' }),
      ]);

      const element = await BillingPage({
        deps: {
          authGateway,
          subscriptionRepository,
          ...checkTrialCards(subscriptionRepository),
        },
        searchParams: Promise.resolve({
          error: 'trial_payment_method_failed',
        }),
      });
      const html = renderToStaticMarkup(element);

      // #1183 review: a stale-terms refusal never reaches Stripe, so the
      // message names no cause.
      const alert = parseHtml(html).querySelector('[role="alert"]');
      expect(alert?.textContent).toBe(
        "We couldn't start adding your card. Review the current terms from the trial banner and try again. If it keeps happening, email support@addictionboards.com.",
      );
      expect(html).not.toContain('open the billing portal');
    });

    it('starts searchParams but waits for the request boundary before requiring a user', async () => {
      const boundary = createDeferred<void>();
      const wait = vi
        .spyOn(requestBoundary, 'awaitRequestBoundary')
        .mockReturnValueOnce(boundary.promise);
      const user = createUser({ id: fixtureUser1Id });
      const authGateway = new FakeAuthGateway(user);
      const subscriptionRepository = new FakeSubscriptionRepository([
        createSubscription({ userId: user.id }),
      ]);
      // Promise.resolve adopts a subclass through its observable then method.
      class SearchParams extends Promise<{ error: string }> {}
      const searchParams = new SearchParams((resolve) =>
        resolve({ error: 'portal_failed' }),
      );
      const started = vi.spyOn(searchParams, 'then');

      const page = BillingPage({
        deps: {
          authGateway,
          subscriptionRepository,
          ...checkTrialCards(subscriptionRepository),
        },
        searchParams,
      });

      await Promise.resolve();
      expect(wait).toHaveBeenCalledOnce();
      expect(started).toHaveBeenCalledOnce();
      expect(authGateway.requireUserCalls).toHaveLength(0);

      boundary.resolve();
      const doc = parseHtml(renderToStaticMarkup(await page));
      expect(authGateway.requireUserCalls).toHaveLength(1);
      expect(
        findElementByText(doc, '*', 'Pro Monthly · Active'),
      ).not.toBeNull();
      expect(doc.querySelector('[role="alert"]')?.textContent).toBe(
        "Couldn't open the billing portal. Please try again.",
      );
      expect(findButtonByText(doc, 'Manage in Stripe')).not.toBeNull();
    });

    it('supports array-valued errors in async searchParams', async () => {
      const user = createUser({ id: fixtureUser1Id });

      const authGateway = new FakeAuthGateway(user);
      const subscriptionRepository = new FakeSubscriptionRepository([
        createSubscription({ userId: user.id }),
      ]);

      const element = await BillingPage({
        deps: {
          authGateway,
          subscriptionRepository,
          ...checkTrialCards(subscriptionRepository),
        },
        searchParams: Promise.resolve({ error: ['portal_failed'] }),
      });
      const html = renderToStaticMarkup(element);

      expect(html).toContain('open the billing portal. Please try again.');
      expect(html).toContain('Manage in Stripe');
    });
  });

  describe('BillingContent', () => {
    it('renders manage button when subscription exists', async () => {
      const subscription = createSubscription();

      const html = renderToStaticMarkup(
        <BillingContent
          subscription={subscription}
          manageBillingAction={async () => undefined}
        />,
      );

      expect(html).toContain('Manage in Stripe');
      expect(html).toContain('Pro Monthly · Active');
    });

    it.each([
      {
        name: 'previous US evening',
        cutoff: '2026-11-01T03:00:00Z',
        expected:
          'November 1, 2026 at 3:00 AM UTC (October 31 at 11:00 PM EDT, October 31 at 8:00 PM PDT)',
      },
      {
        name: 'first fall-back hour',
        cutoff: '2026-11-01T05:30:00Z',
        expected:
          'November 1, 2026 at 5:30 AM UTC (1:30 AM EDT, October 31 at 10:30 PM PDT)',
      },
      {
        name: 'second fall-back hour',
        cutoff: '2026-11-01T06:30:00Z',
        expected:
          'November 1, 2026 at 6:30 AM UTC (1:30 AM EST, October 31 at 11:30 PM PDT)',
      },
      {
        name: 'before spring-forward',
        cutoff: '2026-03-08T06:30:00Z',
        expected:
          'March 8, 2026 at 6:30 AM UTC (1:30 AM EST, March 7 at 10:30 PM PST)',
      },
      {
        name: 'after spring-forward',
        cutoff: '2026-03-08T07:30:00Z',
        expected:
          'March 8, 2026 at 7:30 AM UTC (3:30 AM EDT, March 7 at 11:30 PM PST)',
      },
      {
        name: 'previous US year',
        cutoff: '2027-01-01T03:00:00Z',
        expected:
          'January 1, 2027 at 3:00 AM UTC (December 31, 2026 at 10:00 PM EST, December 31, 2026 at 7:00 PM PST)',
      },
    ])(
      'states the $name cancellation cutoff with UTC, Eastern and Pacific times',
      {
        meta: {
          ruleProof: {
            file: 'app/(app)/app/billing/page.test.tsx',
            title:
              'states the $name cancellation cutoff with UTC, Eastern and Pacific times',
          },
        },
      },
      ({ cutoff, expected }) => {
        const subscription = createSubscription({
          cancelAtPeriodEnd: true,
          currentPeriodEnd: new Date(cutoff),
        });
        const html = renderToStaticMarkup(
          <BillingContent
            subscription={subscription}
            manageBillingAction={async () => undefined}
          />,
        );
        const rendered = parseHtml(html).body.textContent;
        expect(rendered).toContain(
          `Your subscription will cancel on ${expected}. You'll keep access until then.`,
        );
      },
    );

    it('does NOT render manage button when subscription is null', async () => {
      const html = renderToStaticMarkup(<BillingContent subscription={null} />);

      expect(html).not.toContain('Manage in Stripe');
      expect(html).toContain('No subscription found');
    });
  });

  describe('BillingPageView', () => {
    it('renders BillingContent with manage action when subscription exists', async () => {
      const subscription = createSubscription();

      const html = renderToStaticMarkup(
        <BillingPageView
          subscription={subscription}
          manageBillingAction={async () => undefined}
        />,
      );
      const doc = parseHtml(html);
      const heading = findHeadingByText(doc, 'Billing', { level: 1 });

      expect(html).toContain('Billing');
      expect(html).toContain('Manage your subscription');
      expect(html).toContain('Manage in Stripe');
      expect(heading).not.toBeNull();
    });

    it('renders BillingContent without manage action when no subscription exists', async () => {
      const html = renderToStaticMarkup(
        <BillingPageView subscription={null} />,
      );

      expect(html).toContain('Billing');
      expect(html).toContain('No subscription found');
    });
  });
});
