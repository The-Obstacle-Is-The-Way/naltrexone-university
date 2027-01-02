import { describe, expect, it, vi } from 'vitest';
import { executeCreateTrialPaymentMethodAction } from '@/app/(app)/app/trial-payment-method-action-handler';
import * as trialPaymentMethodActions from '@/app/(app)/app/trial-payment-method-actions';
import { createTrialPaymentMethodAction } from '@/app/(app)/app/trial-payment-method-actions';
import type { RefusedRequest } from '@/lib/report-refused-request';
import { ROUTES } from '@/lib/routes';
import { err, ok } from '@/src/adapters/controllers/action-result';

// DEBT-414 F03b: the add-card dialog posts the displayed terms' version and
// the separate renewal opt-in.
const shownTo = crypto.randomUUID();

function createConsentForm(): FormData {
  const formData = new FormData();
  formData.set('shownTo', shownTo);
  formData.set('plan', 'annual');
  formData.set('disclosureVersion', '2026-12-24');
  formData.set('trialEndsAt', '2027-01-02T14:07:31.000Z');
  formData.set('renewalOptIn', 'yes');
  return formData;
}

function createRedirectFn() {
  return vi.fn((url: string): never => {
    throw new Error(`redirect:${url}`);
  });
}

function createRefusalReport() {
  const reported: RefusedRequest[] = [];
  const reportRefusal = async (refused: RefusedRequest) => {
    reported.push(refused);
  };
  return { reported, reportRefusal };
}

describe('trial-payment-method-actions', () => {
  it('exports a one-argument server action boundary', () => {
    expect(createTrialPaymentMethodAction).toHaveLength(1);
    expect(Object.keys(trialPaymentMethodActions)).toEqual([
      'createTrialPaymentMethodAction',
    ]);
  });

  it('redirects to the setup session and passes the form idempotency key', async () => {
    const createSessionFn = vi.fn(async () =>
      ok({ url: 'https://stripe.test/setup' }),
    );
    const formData = createConsentForm();
    formData.set('idempotencyKey', '11111111-1111-1111-1111-111111111111');

    await expect(
      executeCreateTrialPaymentMethodAction(formData, {
        createSessionFn,
        redirectFn: createRedirectFn(),
        ...createRefusalReport(),
      }),
    ).rejects.toThrow('redirect:https://stripe.test/setup');

    expect(createSessionFn).toHaveBeenCalledWith({
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
      termsShownTo: shownTo,
      expectedPlan: 'annual',
      expectedDisclosureVersion: '2026-12-24',
      expectedTrialEndsAt: new Date('2027-01-02T14:07:31.000Z'),
      renewalOptIn: true,
    });
  });

  it('sends a signed-out user to sign-up, to return to billing', async () => {
    const createSessionFn = vi.fn(async () =>
      err('UNAUTHENTICATED', 'Not signed in'),
    );

    await expect(
      executeCreateTrialPaymentMethodAction(createConsentForm(), {
        createSessionFn,
        redirectFn: createRedirectFn(),
        ...createRefusalReport(),
      }),
    ).rejects.toThrow('redirect:/sign-up?redirect_url=%2Fapp%2Fbilling');
  });

  it('rejects a malformed idempotency key before the controller call', async () => {
    const createSessionFn = vi.fn(async () =>
      ok({ url: 'https://stripe.test/setup' }),
    );
    const formData = createConsentForm();
    formData.set('idempotencyKey', 'not-a-uuid');

    await expect(
      executeCreateTrialPaymentMethodAction(formData, {
        createSessionFn,
        redirectFn: createRedirectFn(),
        ...createRefusalReport(),
      }),
    ).resolves.toEqual({ refused: true });
    expect(createSessionFn).not.toHaveBeenCalled();
  });

  it.each([
    ['the renewal opt-in is missing', 'renewalOptIn', null],
    ['the renewal opt-in is not affirmative', 'renewalOptIn', 'no'],
    ['whom the terms were shown to is malformed', 'shownTo', 'someone'],
    ['the displayed plan is missing', 'plan', null],
    ['the displayed plan is invalid', 'plan', 'weekly'],
    ['the displayed version is missing', 'disclosureVersion', null],
    ['the displayed version is malformed', 'disclosureVersion', 'latest'],
    ['the displayed trial end is missing', 'trialEndsAt', null],
    ['the displayed trial end is malformed', 'trialEndsAt', 'soon'],
  ])(
    'refuses without a setup session, and reports it, when %s',
    async (_case, field, value) => {
      const createSessionFn = vi.fn(async () =>
        ok({ url: 'https://stripe.test/setup' }),
      );
      const formData = createConsentForm();
      if (value === null) formData.delete(field);
      else formData.set(field, value);
      const { reported, reportRefusal } = createRefusalReport();

      await expect(
        executeCreateTrialPaymentMethodAction(formData, {
          createSessionFn,
          redirectFn: createRedirectFn(),
          reportRefusal,
        }),
      ).resolves.toEqual({ refused: true });
      expect(createSessionFn).not.toHaveBeenCalled();
      // DEBT-559: the form refuses before any request exists, so nothing else
      // can tell the owner that adding a card is broken.
      expect(reported).toEqual([
        {
          request: 'createTrialPaymentMethodSetupSession',
          message: 'The form is incomplete',
          fields: [field],
        },
      ]);
    },
  );

  it('reports an empty form, which no page of ours ever sent', async () => {
    const { reported, reportRefusal } = createRefusalReport();

    await expect(
      executeCreateTrialPaymentMethodAction(new FormData(), {
        createSessionFn: async () => ok({ url: 'https://stripe.test/setup' }),
        redirectFn: createRedirectFn(),
        reportRefusal,
      }),
    ).resolves.toEqual({ refused: true });

    expect(reported).toMatchObject([
      {
        request: 'createTrialPaymentMethodSetupSession',
        message: 'The form is incomplete',
      },
    ]);
  });

  // A complete form without this field comes from a page opened before the
  // release that added it. Such a page cannot read the answer, so it gets the
  // redirect it knows.
  it('still moves a page from an older release to Billing when it refuses', async () => {
    const createSessionFn = vi.fn(async () =>
      ok({ url: 'https://stripe.test/setup' }),
    );
    const formData = createConsentForm();
    formData.delete('shownTo');
    const { reported, reportRefusal } = createRefusalReport();

    await expect(
      executeCreateTrialPaymentMethodAction(formData, {
        createSessionFn,
        redirectFn: createRedirectFn(),
        reportRefusal,
      }),
    ).rejects.toThrow(
      `redirect:${ROUTES.APP_BILLING}?error=trial_payment_method_failed`,
    );
    expect(createSessionFn).not.toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  it('answers that it refused terms that changed after they were shown', async () => {
    await expect(
      executeCreateTrialPaymentMethodAction(createConsentForm(), {
        createSessionFn: async () =>
          err('VALIDATION_ERROR', 'The displayed add-card terms have changed.'),
        redirectFn: createRedirectFn(),
        ...createRefusalReport(),
      }),
    ).resolves.toEqual({ refused: true });
  });

  it('answers a setup failure without its details', async () => {
    const createSessionFn = vi.fn(async () =>
      err('INTERNAL_ERROR', 'provider secret'),
    );

    await expect(
      executeCreateTrialPaymentMethodAction(createConsentForm(), {
        createSessionFn,
        redirectFn: createRedirectFn(),
        ...createRefusalReport(),
      }),
    ).resolves.toEqual({ refused: true });
  });
});
