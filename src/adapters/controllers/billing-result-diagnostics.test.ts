import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeCreateTrialPaymentMethodAction } from '@/app/(app)/app/trial-payment-method-action-handler';
import { runSubscribeAction } from '@/app/pricing/subscribe-action';
import { logger } from '@/lib/logger';
import { ApplicationError } from '@/src/application/errors';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { createSerializedLogger } from '@/tests/shared/serialized-logger';
import { handleError } from './action-result';
import { createPortalSession } from './billing-controller';
import { createBillingControllerDeps } from './test-helpers/billing-controller-deps';

vi.mock('server-only', () => ({}));

const request = {
  plan: 'monthly',
  expectedOffer: {
    shownTo: crypto.randomUUID(),
    hasTrial: false,
    disclosureVersion: '2026-12-24',
  },
  renewalOptIn: true,
} as const;

describe('billing result diagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('does not log an operational checkout failure again after the controller', async () => {
    const serialized = createSerializedLogger();
    await expect(
      runSubscribeAction(request, {
        createCheckoutSessionFn: async () =>
          handleError(new ApplicationError('STRIPE_ERROR', 'private'), {
            logger: serialized.logger,
          }),
        redirectFn: () => {
          throw new Error('redirect');
        },
        logError: serialized.logger.error.bind(serialized.logger),
      }),
    ).rejects.toThrow('redirect');
    expect(serialized.lines).toHaveLength(1);
  });
  it('does not log an operational add-card failure again after the controller', async () => {
    const log = vi.spyOn(logger, 'error');
    const serialized = createSerializedLogger();
    const form = new FormData();
    form.set('shownTo', crypto.randomUUID());
    form.set('plan', 'monthly');
    form.set('disclosureVersion', '2026-12-24');
    form.set('trialEndsAt', '2027-01-02T14:07:31.000Z');
    form.set('renewalOptIn', 'yes');
    await expect(
      executeCreateTrialPaymentMethodAction(form, {
        reportRefusal: async () => {},
        createSessionFn: async () =>
          handleError(new ApplicationError('STRIPE_ERROR', 'private'), {
            logger: serialized.logger,
          }),
        redirectFn: () => {
          throw new Error('redirect');
        },
      }),
    ).resolves.toEqual({ refused: true });
    expect(serialized.lines).toHaveLength(1);
    expect(log).not.toHaveBeenCalled();
  });
  // The controller leaves an expected refusal unlogged, so the action's own
  // log is its only record (BUG-348).
  it('logs a checkout refusal the controller leaves unlogged, once', async () => {
    const serialized = createSerializedLogger();
    const actionLogger = new FakeLogger();
    await expect(
      runSubscribeAction(request, {
        createCheckoutSessionFn: async () =>
          handleError(new ApplicationError('CONFLICT', 'private'), {
            logger: serialized.logger,
          }),
        redirectFn: () => {
          throw new Error('redirect');
        },
        logError: actionLogger.error.bind(actionLogger),
      }),
    ).rejects.toThrow('redirect');
    expect(serialized.lines).toHaveLength(0);
    expect(actionLogger.errorCalls).toEqual([
      {
        context: { plan: 'monthly', errorCode: 'CONFLICT' },
        msg: 'Stripe checkout failed',
      },
    ]);
  });
  it('logs an add-card refusal the controller leaves unlogged, once', async () => {
    const log = vi.spyOn(logger, 'error');
    const serialized = createSerializedLogger();
    const form = new FormData();
    form.set('shownTo', crypto.randomUUID());
    form.set('plan', 'monthly');
    form.set('disclosureVersion', '2026-12-24');
    form.set('trialEndsAt', '2027-01-02T14:07:31.000Z');
    form.set('renewalOptIn', 'yes');
    await expect(
      executeCreateTrialPaymentMethodAction(form, {
        reportRefusal: async () => {},
        createSessionFn: async () =>
          handleError(new ApplicationError('NOT_FOUND', 'private'), {
            logger: serialized.logger,
          }),
        redirectFn: () => {
          throw new Error('redirect');
        },
      }),
    ).resolves.toEqual({ refused: true });
    expect(serialized.lines).toHaveLength(0);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      { errorCode: 'NOT_FOUND' },
      'Trial payment-method setup failed',
    );
  });
  // An operational portal failure is logged once by the real action, naming
  // it, so the redirect that follows is not a silent failure.
  it('logs an operational portal failure once with its action name', async () => {
    const logger = new FakeLogger();
    const deps = createBillingControllerDeps({
      portalThrows: new ApplicationError('STRIPE_ERROR', 'private detail'),
    });

    const result = await createPortalSession({}, deps, { logger });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'STRIPE_ERROR' },
    });
    expect(logger.errorCalls).toHaveLength(1);
    expect(logger.errorCalls[0]?.context).toMatchObject({
      action: 'createPortalSession',
      err: { code: 'STRIPE_ERROR' },
    });
    expect(JSON.stringify(logger.errorCalls)).not.toContain('private detail');
  });
});
