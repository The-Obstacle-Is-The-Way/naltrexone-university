import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelSubscriptionAction,
  manageBillingAction as manageBillingFromApp,
} from '@/app/(app)/app/billing/manage-billing-actions';
import { removeBookmarkAction } from '@/app/(app)/app/bookmarks/bookmarks-actions';
import { createTrialPaymentMethodAction } from '@/app/(app)/app/trial-payment-method-actions';
import { POST as submitExpiredExam } from '@/app/api/practice/exam-submission/route';
import { manageBillingAction as manageBillingFromPricing } from '@/app/pricing/manage-billing-actions';
import {
  subscribeAnnualAction,
  subscribeMonthlyAction,
} from '@/app/pricing/subscribe-actions';
import { logger } from '@/lib/logger';
import { ROUTES, toPricingRoute } from '@/lib/routes';

// Where Next's real redirect sends the browser: its digest reads
// NEXT_REDIRECT;<type>;<url>;<status>;.
async function redirectTarget(
  action: (formData: FormData) => Promise<unknown>,
): Promise<string> {
  try {
    await action(new FormData());
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT;'))
      return digest.split(';')[2] ?? '';
    throw error;
  }
  throw new Error('expected a redirect');
}

// The exported actions are thin: they pass the form data to a logic module
// with production dependencies, and their tests inject through that module.
// Each redirect target below is the one its action's page expects.
describe('exported server action wrappers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('removeBookmarkAction rejects an empty form with a fresh signal at Bookmarks', async () => {
    const target = new URL(
      await redirectTarget(removeBookmarkAction),
      'https://example.org',
    );
    expect(target.pathname).toBe(ROUTES.APP_BOOKMARKS);
    expect(target.searchParams.get('error')).toBe('missing_question_id');
    expect(target.searchParams.get('signal')).toBeTruthy();
  });

  it.each([
    [
      'subscribeMonthlyAction',
      subscribeMonthlyAction,
      toPricingRoute({ checkout: 'error', plan: 'monthly' }),
    ],
    [
      'subscribeAnnualAction',
      subscribeAnnualAction,
      toPricingRoute({ checkout: 'error', plan: 'annual' }),
    ],
  ])(
    '%s rejects an empty form at its own page',
    async (_name, action, target) => {
      expect(await redirectTarget(action)).toBe(target);
    },
  );

  // Its form is in the layout: a redirect would build every page there again.
  it('createTrialPaymentMethodAction answers an empty form, and the page moves', async () => {
    await expect(
      createTrialPaymentMethodAction(new FormData()),
    ).resolves.toEqual({ refused: true });
  });

  // The unit environment has no app configuration, so the billing controller
  // cannot load its dependencies. The actions share one logic module, and
  // each passes its own redirects, so each reaches its own failure page.
  it.each([
    [
      'cancellation review',
      cancelSubscriptionAction,
      '/app/billing?error=cancellation_failed',
    ],
    ['pricing', manageBillingFromPricing, toPricingRoute({ portal: 'error' })],
    [
      'app billing',
      manageBillingFromApp,
      `${ROUTES.APP_BILLING}?error=portal_failed`,
    ],
  ])(
    'the %s portal action reaches its own failure page',
    async (_where, action, target) => {
      expect(await redirectTarget(action)).toBe(target);
    },
  );

  // DEBT-559: a page that sends an incomplete form is broken, and the owner
  // must hear of it. Every other test hands in a report of its own.
  it.each([
    ['setBookmark', removeBookmarkAction],
    ['createCheckoutSession', subscribeMonthlyAction],
    ['createCheckoutSession', subscribeAnnualAction],
    ['createTrialPaymentMethodSetupSession', createTrialPaymentMethodAction],
  ])('an empty form is reported as a refused %s', async (request, action) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    // Three of them end in a redirect, which Next throws.
    await action(new FormData()).catch(() => {});

    expect(warn.mock.calls).toEqual([
      [expect.objectContaining({ request }), 'page_request_refused'],
    ]);
  });

  it('an exam submission that seems to come from another site is reported', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    const response = await submitExpiredExam(
      new Request('https://example.org/api/practice/exam-submission', {
        method: 'POST',
        headers: { origin: 'https://elsewhere.example.net' },
      }),
    );

    expect(response.status).toBe(403);
    expect(warn.mock.calls).toEqual([
      [
        expect.objectContaining({ request: 'finalizeExamAnswers' }),
        'page_request_refused',
      ],
    ]);
  });

  it.each([
    ['removeBookmarkAction', removeBookmarkAction],
    ['subscribeMonthlyAction', subscribeMonthlyAction],
    ['subscribeAnnualAction', subscribeAnnualAction],
    ['createTrialPaymentMethodAction', createTrialPaymentMethodAction],
    ['the pricing manageBillingAction', manageBillingFromPricing],
    ['the app billing manageBillingAction', manageBillingFromApp],
    ['cancelSubscriptionAction', cancelSubscriptionAction],
  ])(
    '%s does nothing when its input is not form data',
    async (_name, action) => {
      // A client can send any value; Reflect.apply calls the action as it would.
      await expect(
        Reflect.apply(action, undefined, [{ get: () => 'x' }]),
      ).resolves.toBeUndefined();
    },
  );
});
