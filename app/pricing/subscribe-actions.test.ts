import { describe, expect, it, vi } from 'vitest';
import { runSubscribeAction } from '@/app/pricing/subscribe-action';
import {
  subscribeAnnualAction,
  subscribeMonthlyAction,
} from '@/app/pricing/subscribe-actions';
import { subscribeToPlan } from '@/app/pricing/subscribe-to-plan';
import type { RefusedRequest } from '@/lib/report-refused-request';
import {
  AUTH_REDIRECT_QUERY_PARAM,
  ROUTES,
  toPricingRoute,
  toSignUpRedirectRoute,
} from '@/lib/routes';
import { err, ok } from '@/src/adapters/controllers/action-result';

function createRedirectFn() {
  return vi.fn((url: string): never => {
    throw new Error(`redirect:${url}`);
  });
}

const displayedOffer = {
  shownTo: crypto.randomUUID(),
  hasTrial: true,
  disclosureVersion: '2026-09-16',
  trialOffer: {
    trialEndsAt: new Date('2027-01-02T14:07:31.000Z'),
    signature: 'a'.repeat(64),
  },
};

function createConsentForm(): FormData {
  const { disclosureVersion, trialOffer } = displayedOffer;
  const data = new FormData();
  data.set('shownTo', displayedOffer.shownTo);
  data.set('hasTrial', 'true');
  data.set('disclosureVersion', disclosureVersion);
  data.set('trialEndsAt', trialOffer.trialEndsAt.toISOString());
  data.set('trialOfferSignature', trialOffer.signature);
  data.set('renewalOptIn', 'yes');
  return data;
}

function createRefusalReport() {
  const reported: RefusedRequest[] = [];
  const reportRefusal = async (refused: RefusedRequest) => {
    reported.push(refused);
  };
  return { reported, reportRefusal };
}

describe('app/pricing/subscribe-actions', () => {
  it('subscribes monthly via runSubscribeAction with injected deps', async () => {
    const createCheckoutSessionFn = vi.fn(async ({ plan }: { plan: string }) =>
      ok({ url: `https://checkout/${plan}` }),
    );

    const redirectFn = createRedirectFn();

    await expect(
      subscribeToPlan('monthly', createConsentForm(), {
        createCheckoutSessionFn,
        redirectFn,
      }),
    ).rejects.toMatchObject({
      message: 'redirect:https://checkout/monthly',
    });

    expect(createCheckoutSessionFn).toHaveBeenCalledWith({
      plan: 'monthly',
      expectedOffer: displayedOffer,
      renewalOptIn: true,
    });
  });

  it('subscribes annual via runSubscribeAction with injected deps', async () => {
    const createCheckoutSessionFn = vi.fn(async ({ plan }: { plan: string }) =>
      ok({ url: `https://checkout/${plan}` }),
    );

    const redirectFn = createRedirectFn();

    await expect(
      subscribeToPlan('annual', createConsentForm(), {
        createCheckoutSessionFn,
        redirectFn,
      }),
    ).rejects.toMatchObject({
      message: 'redirect:https://checkout/annual',
    });

    expect(createCheckoutSessionFn).toHaveBeenCalledWith({
      plan: 'annual',
      expectedOffer: displayedOffer,
      renewalOptIn: true,
    });
  });

  it('preserves the selected plan and return destination when redirecting an unauthenticated checkout attempt', async () => {
    const createCheckoutSessionFn = vi.fn(async () =>
      err('UNAUTHENTICATED', 'Not signed in'),
    );

    const redirectFn = createRedirectFn();

    await expect(
      subscribeToPlan('monthly', createConsentForm(), {
        createCheckoutSessionFn,
        redirectFn,
      }),
    ).rejects.toMatchObject({
      message: `redirect:${toSignUpRedirectRoute(
        toPricingRoute({ plan: 'monthly' }),
      )}`,
    });

    const redirectUrl = redirectFn.mock.calls[0]?.[0];
    if (!redirectUrl) throw new Error('Expected redirect url');
    const url = new URL(redirectUrl, 'https://example.com');
    expect(url.pathname).toBe(ROUTES.SIGN_UP);
    expect(url.searchParams.get(AUTH_REDIRECT_QUERY_PARAM)).toBe(
      toPricingRoute({ plan: 'monthly' }),
    );
    expect(createCheckoutSessionFn).toHaveBeenCalledWith({
      plan: 'monthly',
      expectedOffer: displayedOffer,
      renewalOptIn: true,
    });
  });

  it('redirects back to pricing when checkout session fails', async () => {
    const createCheckoutSessionFn = vi.fn(async () =>
      err('INTERNAL_ERROR', 'Boom'),
    );

    const redirectFn = createRedirectFn();

    await expect(
      subscribeToPlan('monthly', createConsentForm(), {
        createCheckoutSessionFn,
        redirectFn,
        logError: () => undefined,
      }),
    ).rejects.toMatchObject({
      message: 'redirect:/pricing?checkout=error&plan=monthly',
    });

    expect(createCheckoutSessionFn).toHaveBeenCalledWith({
      plan: 'monthly',
      expectedOffer: displayedOffer,
      renewalOptIn: true,
    });
  });

  it('redirects back to pricing when checkout session fails with default logError', async () => {
    const createCheckoutSessionFn = vi.fn(async () =>
      err('INTERNAL_ERROR', 'Boom'),
    );

    const redirectFn = createRedirectFn();

    await expect(
      subscribeToPlan('monthly', createConsentForm(), {
        createCheckoutSessionFn,
        redirectFn,
      }),
    ).rejects.toMatchObject({
      message: 'redirect:/pricing?checkout=error&plan=monthly',
    });

    expect(createCheckoutSessionFn).toHaveBeenCalledWith({
      plan: 'monthly',
      expectedOffer: displayedOffer,
      renewalOptIn: true,
    });
  });

  // A pricing page rendered before this release still posts a key. Honoring it
  // could send the buyer to a Stripe page that a later submit replaced.
  it('ignores a request key a form posts', async () => {
    const createCheckoutSessionFn = vi.fn(async () =>
      ok({ url: 'https://checkout/monthly' }),
    );
    const formData = createConsentForm();
    formData.set('idempotencyKey', '11111111-1111-1111-1111-111111111111');

    await expect(
      subscribeToPlan('monthly', formData, {
        createCheckoutSessionFn,
        redirectFn: createRedirectFn(),
      }),
    ).rejects.toMatchObject({
      message: 'redirect:https://checkout/monthly',
    });

    expect(createCheckoutSessionFn).toHaveBeenCalledExactlyOnceWith({
      plan: 'monthly',
      expectedOffer: displayedOffer,
      renewalOptIn: true,
    });
  });

  it.each(['monthly', 'annual'] as const)(
    'rejects a %s browser submit without displayed consent identity',
    async (plan) => {
      const createCheckoutSessionFn = vi.fn(async () =>
        ok({ url: 'https://checkout/unexpected' }),
      );
      const redirectFn = createRedirectFn();
      const { reported, reportRefusal } = createRefusalReport();
      await expect(
        subscribeToPlan(plan, new FormData(), {
          createCheckoutSessionFn,
          redirectFn,
          reportRefusal,
        }),
      ).rejects.toThrow('redirect:/pricing?checkout=error&plan=');
      expect(createCheckoutSessionFn).not.toHaveBeenCalled();
      // DEBT-559: the form refuses before any request exists, so nothing else
      // can tell the owner that Subscribe is broken.
      expect(reported).toEqual([
        {
          request: 'createCheckoutSession',
          message: 'The form is incomplete',
          fields: ['disclosureVersion', 'hasTrial', 'renewalOptIn'],
        },
      ]);
    },
  );

  // DEBT-414 F03: the browser requires the opt-in; the server does too.
  it.each([
    ['missing', null],
    ['not the affirmative value', 'no'],
  ])(
    'rejects a submission whose renewal opt-in is %s without creating Checkout',
    async (_case, value) => {
      const createCheckoutSessionFn = vi.fn(async () =>
        ok({ url: 'https://checkout/monthly' }),
      );
      const redirectFn = createRedirectFn();
      const form = createConsentForm();
      if (value === null) form.delete('renewalOptIn');
      else form.set('renewalOptIn', value);

      const { reported, reportRefusal } = createRefusalReport();

      await expect(
        subscribeToPlan('monthly', form, {
          createCheckoutSessionFn,
          redirectFn,
          reportRefusal,
        }),
      ).rejects.toMatchObject({
        message: `redirect:${toPricingRoute({ checkout: 'error', plan: 'monthly' })}`,
      });
      expect(createCheckoutSessionFn).not.toHaveBeenCalled();
      expect(reported).toMatchObject([{ fields: ['renewalOptIn'] }]);
    },
  );

  // DEBT-414 F19b: the form returns the exact trial end it displayed, with the
  // server's signature of that offer. Without both, the use case refuses it as
  // a changed offer, which reopens the dialog with current terms. But our form
  // always sends both, so the owner hears of a form that did not (DEBT-559).
  it.each([
    ['neither field', { trialEndsAt: null, trialOfferSignature: null }],
    ['only a trial end', { trialOfferSignature: null }],
    ['only a signature', { trialEndsAt: null }],
    ['an unreadable trial end', { trialEndsAt: 'soon' }],
  ])(
    'passes no trial offer, and reports it, when the form has %s',
    async (_case, fields) => {
      const createCheckoutSessionFn = vi.fn(async () =>
        ok({ url: 'https://checkout/monthly' }),
      );
      const form = createConsentForm();
      for (const [name, value] of Object.entries(fields)) {
        if (value === null) form.delete(name);
        else form.set(name, value);
      }
      const { reported, reportRefusal } = createRefusalReport();

      await expect(
        subscribeToPlan('monthly', form, {
          createCheckoutSessionFn,
          redirectFn: createRedirectFn(),
          reportRefusal,
        }),
      ).rejects.toThrow('redirect:https://checkout/monthly');

      const { trialOffer: _notSent, ...offerWithoutItsTrial } = displayedOffer;
      expect(createCheckoutSessionFn).toHaveBeenCalledWith({
        plan: 'monthly',
        expectedOffer: offerWithoutItsTrial,
        renewalOptIn: true,
      });
      expect(reported).toEqual([
        {
          request: 'createCheckoutSession',
          message: 'The trial came without its end or signature',
          fields: ['trialEndsAt', 'trialOfferSignature'],
        },
      ]);
    },
  );

  it('reports nothing about a form without a trial', async () => {
    const form = createConsentForm();
    form.set('hasTrial', 'false');
    form.delete('trialEndsAt');
    form.delete('trialOfferSignature');
    const { reported, reportRefusal } = createRefusalReport();

    await expect(
      subscribeToPlan('monthly', form, {
        createCheckoutSessionFn: async () =>
          ok({ url: 'https://checkout/monthly' }),
        redirectFn: createRedirectFn(),
        reportRefusal,
      }),
    ).rejects.toThrow('redirect:https://checkout/monthly');

    expect(reported).toEqual([]);
  });

  // BUG-411: such a form comes from a page opened before the release that added
  // the field, so it is no fault to report.
  it('shows the current offer when a complete form does not say whom it was shown to', async () => {
    const form = createConsentForm();
    form.delete('shownTo');
    const createCheckoutSessionFn = vi.fn(async () =>
      ok({ url: 'https://checkout/unexpected' }),
    );
    const { reported, reportRefusal } = createRefusalReport();

    await expect(
      subscribeToPlan('monthly', form, {
        createCheckoutSessionFn,
        redirectFn: createRedirectFn(),
        reportRefusal,
      }),
    ).rejects.toThrow(
      `redirect:${toPricingRoute({ checkout: 'offer_changed', plan: 'monthly' })}`,
    );

    expect(createCheckoutSessionFn).not.toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  // A form from before that release still had its trial's end and signature.
  it('reports a trial form that lacks both its trial and whom it was shown to', async () => {
    const form = createConsentForm();
    form.delete('shownTo');
    form.delete('trialEndsAt');
    const { reported, reportRefusal } = createRefusalReport();

    await expect(
      subscribeToPlan('monthly', form, {
        createCheckoutSessionFn: async () =>
          ok({ url: 'https://checkout/unexpected' }),
        redirectFn: createRedirectFn(),
        reportRefusal,
      }),
    ).rejects.toThrow('redirect:/pricing?checkout=offer_changed&plan=monthly');

    expect(reported).toMatchObject([
      { fields: ['trialEndsAt', 'trialOfferSignature'] },
    ]);
  });

  it('rejects a malformed trial identity without creating Checkout', async () => {
    const data = createConsentForm();
    data.set('hasTrial', 'yes');
    const createCheckoutSessionFn = vi.fn(async () =>
      ok({ url: 'https://checkout/unexpected' }),
    );
    const { reportRefusal } = createRefusalReport();
    await expect(
      subscribeToPlan('monthly', data, {
        createCheckoutSessionFn,
        redirectFn: createRedirectFn(),
        reportRefusal,
      }),
    ).rejects.toThrow('redirect:/pricing?checkout=error&plan=monthly');
    expect(createCheckoutSessionFn).not.toHaveBeenCalled();
  });

  it('does not include internal error params in redirect urls even in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    try {
      const longMessage = 'x'.repeat(250);

      type CreateCheckoutSessionFn = Parameters<
        typeof runSubscribeAction
      >[1]['createCheckoutSessionFn'];
      const createCheckoutSessionFn = vi.fn<CreateCheckoutSessionFn>(async () =>
        err('INTERNAL_ERROR', longMessage),
      );

      const redirectFn = createRedirectFn();
      const logError = vi.fn();

      await expect(
        runSubscribeAction(
          {
            plan: 'monthly',
            expectedOffer: displayedOffer,
            renewalOptIn: true,
          },
          {
            createCheckoutSessionFn,
            redirectFn,
            logError,
          },
        ),
      ).rejects.toMatchObject({
        message: expect.stringContaining('redirect:/pricing?'),
      });

      const redirectUrl = redirectFn.mock.calls[0]?.[0];
      if (!redirectUrl) throw new Error('Expected redirect url');

      const url = new URL(redirectUrl, 'https://example.com');
      expect(url.pathname).toBe('/pricing');
      expect(url.searchParams.get('checkout')).toBe('error');
      expect(url.searchParams.get('plan')).toBe('monthly');
      expect(url.searchParams.get('error_code')).toBeNull();
      expect(url.searchParams.get('error_message')).toBeNull();

      // The controller owns the operational diagnostic before this result.
      expect(logError).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // BUG-325: a refused input is the caller's mistake, a forgery, or an offer
  // that changed since the page loaded. It is not a checkout failure, so it is
  // a warning with bounded content, never the caller's text.
  it('warns about a refused input instead of logging an error', async () => {
    const logError = vi.fn();
    const logWarn = vi.fn();
    const redirectFn = createRedirectFn();

    await expect(
      runSubscribeAction(
        {
          plan: 'annual',
          expectedOffer: displayedOffer,
          renewalOptIn: true,
        },
        {
          createCheckoutSessionFn: async () =>
            err('VALIDATION_ERROR', 'Invalid input'),
          redirectFn,
          logError,
          logWarn,
        },
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining('redirect:/pricing?'),
    });

    expect(redirectFn).toHaveBeenCalledWith(
      '/pricing?checkout=error&plan=annual',
    );
    expect(logError).not.toHaveBeenCalled();
    expect(logWarn).toHaveBeenCalledWith(
      { plan: 'annual', errorCode: 'VALIDATION_ERROR' },
      'Stripe checkout refused its input',
    );
  });

  // A client can call an exported server action with any arguments, so the
  // exported actions take only their form data; tests inject through
  // subscribeToPlan.
  it.each([subscribeMonthlyAction, subscribeAnnualAction])(
    'exports an action that takes only its form data',
    async (action) => {
      expect(action.length).toBe(1);
      await expect(action(new FormData())).rejects.toThrow('NEXT_REDIRECT');
    },
  );
});
