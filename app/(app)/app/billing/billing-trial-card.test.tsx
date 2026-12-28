// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import type { TrialPaymentMethodSetupTerminalReason } from '@/src/application/ports/repositories';
import {
  FakeAuthGateway,
  FakeSubscriptionRepository,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import {
  seedTrialSetupOperation,
  type TrialSetupOperationStage,
} from '@/src/application/test-helpers/trial-payment-method-setup-operations';
import {
  CheckTrialCardSetupUseCase,
  CheckTrialSavedCardUseCase,
} from '@/src/application/use-cases';
import { createSubscription, createUser } from '@/src/domain/test-helpers';
import type { SubscriptionStatus } from '@/src/domain/value-objects';
import { parseHtml } from '@/tests/shared/dom-helpers';

let BillingPage: typeof import('./page').default;
let BillingContent: typeof import('./page').BillingContent;

beforeAll(async () => {
  ({ default: BillingPage, BillingContent } = await import('./page'));
});

// BUG-308: Billing names the plan and status, says whether a trial renews on
// a saved card, and acknowledges the learner's return from the add-card flow.
describe('Billing for a trial learner', () => {
  const user = createUser({ id: crypto.randomUUID() });

  async function renderBillingPage(input: {
    cardSaved: boolean;
    /** How far an add-card page got, when no card was saved. */
    setup?: {
      stage: TrialSetupOperationStage;
      terminalReason?: TrialPaymentMethodSetupTerminalReason;
    };
    status?: SubscriptionStatus;
    currentPeriodEnd?: Date;
    cancelAtPeriodEnd?: boolean;
    trialPaymentMethod?: string;
    error?: string;
  }) {
    const subscriptions = new FakeSubscriptionRepository([
      {
        subscription: createSubscription({
          userId: user.id,
          status: input.status ?? 'inTrial',
          ...(input.currentPeriodEnd
            ? { currentPeriodEnd: input.currentPeriodEnd }
            : {}),
          cancelAtPeriodEnd: input.cancelAtPeriodEnd ?? false,
        }),
        externalSubscriptionId: 'sub_trial',
      },
    ]);
    const operations = new FakeTrialPaymentMethodSetupOperationRepository();
    const setup = input.cardSaved
      ? { stage: 'completed' as const }
      : input.setup;
    if (setup) {
      await seedTrialSetupOperation(operations, {
        userId: user.id,
        stripeSubscriptionId: 'sub_trial',
        ...setup,
      });
    }
    const element = await BillingPage({
      deps: {
        authGateway: new FakeAuthGateway(user),
        subscriptionRepository: subscriptions,
        checkTrialSavedCardUseCase: new CheckTrialSavedCardUseCase(
          subscriptions,
          operations,
        ),
        checkTrialCardSetupUseCase: new CheckTrialCardSetupUseCase(
          subscriptions,
          operations,
        ),
      },
      searchParams: Promise.resolve({
        ...(input.trialPaymentMethod
          ? { trial_payment_method: input.trialPaymentMethod }
          : {}),
        ...(input.error ? { error: input.error } : {}),
      }),
    });
    return parseHtml(renderToStaticMarkup(element));
  }

  it('names the plan and status instead of raw values', () => {
    const doc = parseHtml(
      renderToStaticMarkup(
        <BillingContent
          subscription={createSubscription({
            plan: 'monthly',
            status: 'active',
          })}
          manageBillingAction={async () => undefined}
        />,
      ),
    );

    expect(doc.body.textContent).toContain('Pro Monthly · Active');
    expect(doc.body.textContent).not.toContain('monthly · active');
  });

  it('states the renewal on a saved card for a trial', async () => {
    const doc = await renderBillingPage({ cardSaved: true });

    expect(doc.body.textContent).toContain('Pro Monthly · Free trial');
    expect(doc.body.textContent).toContain(
      'Renews at $29 per month on your saved card when your trial ends, until you cancel.',
    );
  });

  it('states that a trial without a card ends without a charge', async () => {
    const doc = await renderBillingPage({ cardSaved: false });

    expect(doc.body.textContent).toContain(
      'No card on file. Your trial ends without a charge unless you add a card from the trial banner.',
    );
  });

  // BUG-364 (DEBT-414 F22): a scheduled cancellation ends the trial without
  // a charge, saved card or not, so the line promises no renewal. Without a
  // card, undoing the cancellation alone still ends the trial.
  it.each([
    [
      true,
      'Your trial ends without a charge. To keep access after it, undo the cancellation in Stripe, or email support@addictionboards.com.',
    ],
    [
      false,
      'Your trial ends without a charge. To keep access after it, undo the cancellation in Stripe and then add a card, or email support@addictionboards.com.',
    ],
  ])(
    'states that a trial with cancellation scheduled ends without a charge (saved card=%s)',
    {
      meta: {
        ruleProof: {
          file: 'app/(app)/app/billing/billing-trial-card.test.tsx',
          title:
            'states that a trial with cancellation scheduled ends without a charge (saved card=%s)',
        },
      },
    },
    async (cardSaved, line) => {
      const doc = await renderBillingPage({
        cardSaved,
        cancelAtPeriodEnd: true,
      });
      const text = doc.body.textContent;

      expect(text).toContain(line);
      expect(text).toContain('Cancellation scheduled');
      expect(text).not.toContain('Renews at');
      expect(text).not.toContain('from the trial banner');
    },
  );

  it.each([false, true])(
    'offers no way to add a card in the last minute (cancellation scheduled=%s)',
    async (cancelAtPeriodEnd) => {
      const doc = await renderBillingPage({
        cardSaved: false,
        currentPeriodEnd: new Date(Date.now() + 30_000),
        cancelAtPeriodEnd,
        error: 'trial_payment_method_failed',
      });
      expect(doc.body.textContent).not.toContain('trial banner');
      expect(doc.body.textContent).not.toContain('then add a card');
      expect(doc.body.textContent).toContain(
        'It’s too late to add a card to this trial.',
      );
    },
  );

  it('does not say a running trial ended when the card arrived in its last minute', async () => {
    const doc = await renderBillingPage({
      cardSaved: false,
      currentPeriodEnd: new Date(Date.now() + 30_000),
      setup: { stage: 'terminalBeforeAttach', terminalReason: 'trial_ended' },
      trialPaymentMethod: 'success',
    });
    expect(doc.querySelector('[role="status"]')?.textContent).toBe(
      'Your card arrived too late for this trial. We didn’t keep it.',
    );
  });

  it.each([
    ['active', false],
    ['inTrial', true],
  ] as const)(
    'does not send a stale form back to a missing add-card button (%s)',
    async (status, cardSaved) => {
      const doc = await renderBillingPage({
        cardSaved,
        status,
        error: 'trial_payment_method_failed',
      });
      const alert = doc.querySelector('[role="alert"]')?.textContent;
      expect(alert).toContain('support@addictionboards.com');
      expect(alert).not.toContain('trial banner');
    },
  );

  // BUG-364: a page loaded before the cancellation can still send the
  // add-card form, which is refused; the trial banner no longer offers terms.
  it('names the scheduled cancellation when the add-card flow is refused', async () => {
    const doc = await renderBillingPage({
      cardSaved: false,
      cancelAtPeriodEnd: true,
      error: 'trial_payment_method_failed',
    });

    expect(doc.querySelector('[role="alert"]')?.textContent).toBe(
      "We couldn't add your card because your trial's cancellation is scheduled.",
    );
  });

  it.each([
    ['success', true, 'Your card is saved.'],
    [
      'success',
      false,
      'Stripe is confirming your card. Refresh this page in a moment.',
    ],
    ['cancel', false, 'No card was added. Your trial continues.'],
  ] as const)(
    'acknowledges trial_payment_method=%s with a saved card=%s',
    async (trialPaymentMethod, cardSaved, message) => {
      const doc = await renderBillingPage({
        cardSaved,
        setup: { stage: 'pending' },
        trialPaymentMethod,
      });

      expect(doc.querySelector('[role="status"]')?.textContent).toBe(message);
    },
  );

  // BUG-364: completion after the cancellation keeps no card, so waiting for
  // Stripe would never end.
  it.each([
    ['success', true, 'Your card is saved.'],
    [
      'success',
      false,
      "Your trial's cancellation is scheduled, so the card was not saved.",
    ],
  ] as const)(
    'acknowledges trial_payment_method=%s with a saved card=%s once cancellation is scheduled',
    async (trialPaymentMethod, cardSaved, message) => {
      const doc = await renderBillingPage({
        cardSaved,
        setup: { stage: 'pending' },
        cancelAtPeriodEnd: true,
        trialPaymentMethod,
      });

      expect(doc.querySelector('[role="status"]')?.textContent).toBe(message);
    },
  );

  // DEBT-414 F19b: a refused card is final, so the page says so and why,
  // instead of asking the learner to wait for Stripe.
  it.each([
    [
      'trial_ended',
      'canceled',
      'Your card arrived too late for this trial. We didn’t keep it.',
    ],
    [
      'trial_end_changed',
      'inTrial',
      "Your trial's end was changed from the time you agreed to, so we didn't keep your card. Email support@addictionboards.com for help.",
    ],
    [
      'trial_cancellation_scheduled',
      'inTrial',
      "Your trial's cancellation is scheduled, so the card was not saved.",
    ],
    [
      'subscription_inactive',
      'canceled',
      "Your subscription is no longer active, so we didn't keep your card.",
    ],
    [
      'billing_ownership_mismatch',
      'inTrial',
      "We couldn't match the card to your subscription, so it was not saved. Email support@addictionboards.com.",
    ],
  ] as const)(
    'says why a card was refused: %s',
    async (terminalReason, status, message) => {
      const doc = await renderBillingPage({
        cardSaved: false,
        setup: { stage: 'terminalAfterDefault', terminalReason },
        status,
        trialPaymentMethod: 'success',
      });

      expect(doc.querySelector('[role="status"]')?.textContent).toBe(message);
    },
  );

  // The trial can convert, or end, while the learner is still on the page.
  it('confirms the saved card once the trial has become a paid plan', async () => {
    const doc = await renderBillingPage({
      cardSaved: true,
      status: 'active',
      trialPaymentMethod: 'success',
    });

    expect(doc.querySelector('[role="status"]')?.textContent).toBe(
      'Your card is saved.',
    );
  });

  it('does not say a trial continues once it has ended', async () => {
    const doc = await renderBillingPage({
      cardSaved: false,
      status: 'canceled',
      trialPaymentMethod: 'cancel',
    });

    expect(doc.querySelector('[role="status"]')?.textContent).toBe(
      'No card was added.',
    );
  });

  it('says nothing about a card without an add-card page to report on', async () => {
    const doc = await renderBillingPage({
      cardSaved: false,
      trialPaymentMethod: 'success',
    });

    expect(doc.querySelector('[role="status"]')).toBeNull();
  });

  it('shows no return notice without the add-card return parameter', async () => {
    const doc = await renderBillingPage({ cardSaved: true });

    expect(doc.querySelector('[role="status"]')).toBeNull();
  });
});
