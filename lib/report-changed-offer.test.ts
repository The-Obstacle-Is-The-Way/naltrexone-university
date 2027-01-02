import { describe, expect, it } from 'vitest';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakeRateLimiter,
} from '@/src/application/test-helpers/fakes';
import { reportChangedOffer } from './report-changed-offer';

// DEBT-559: terms can change after a page has shown them. It then shows the
// new ones, so the same learner does not meet that twice in a row. A page that
// keeps showing old terms refuses everyone who wants to pay.

const counted = {
  success: true,
  limit: 1,
  remaining: 0,
  retryAfterSeconds: 0,
};
const repeated = { ...counted, success: false, retryAfterSeconds: 900 };

function setup(rateLimiter: FakeRateLimiter) {
  const alerts = new FakeOperationalAlerts();
  const logger = new FakeLogger();
  const afterReply: Array<() => Promise<void>> = [];
  const deps = {
    getSessionClerkUserId: async (): Promise<string | null> => 'user_1',
    runAfterReply: async (work: () => Promise<void>) => {
      afterReply.push(work);
    },
    loadRateLimiter: async () => rateLimiter,
    loadAlerts: async () => alerts,
    logger,
  };
  const reply = async () => {
    for (const work of afterReply.splice(0)) await work();
  };
  return { alerts, logger, deps, reply };
}

describe('reportChangedOffer', () => {
  it('raises an alert only when the same learner meets changed terms again', async () => {
    const rateLimiter = new FakeRateLimiter([counted, repeated]);
    const { alerts, deps, reply } = setup(rateLimiter);

    await reportChangedOffer('createCheckoutSession', deps);
    await reply();
    expect(alerts.raised).toEqual([]);

    await reportChangedOffer('createCheckoutSession', deps);
    await reply();
    expect(alerts.raised).toEqual([
      { kind: 'page_shows_old_terms.createCheckoutSession', count: 1 },
    ]);
  });

  it('counts each learner and each form on their own, for half an hour', async () => {
    const rateLimiter = new FakeRateLimiter();
    const { deps, reply } = setup(rateLimiter);

    await reportChangedOffer('createCheckoutSession', deps);
    await reportChangedOffer('createTrialPaymentMethodSetupSession', deps);
    await reportChangedOffer('createCheckoutSession', {
      ...deps,
      getSessionClerkUserId: async () => 'user_2',
    });
    await reply();

    const halfAnHour = { limit: 1, windowMs: 30 * 60 * 1000 };
    expect(rateLimiter.inputs).toEqual([
      { key: 'changed-offer:createCheckoutSession:user_1', ...halfAnHour },
      {
        key: 'changed-offer:createTrialPaymentMethodSetupSession:user_1',
        ...halfAnHour,
      },
      { key: 'changed-offer:createCheckoutSession:user_2', ...halfAnHour },
    ]);
  });

  it('counts only after the learner has their reply', async () => {
    const rateLimiter = new FakeRateLimiter();
    const { deps, reply } = setup(rateLimiter);

    await reportChangedOffer('createCheckoutSession', deps);
    expect(rateLimiter.inputs).toEqual([]);

    await reply();
    expect(rateLimiter.inputs).toHaveLength(1);
  });

  it('never fails its caller, and logs it, when the count fails', async () => {
    const { alerts, deps, logger, reply } = setup(
      new FakeRateLimiter(new Error('no database')),
    );

    await reportChangedOffer('createCheckoutSession', deps);
    await expect(reply()).resolves.toBeUndefined();

    expect(alerts.raised).toEqual([]);
    expect(logger.errorCalls).toEqual([
      {
        context: {
          request: 'createCheckoutSession',
          error: expect.objectContaining({ name: 'Error' }),
        },
        msg: 'operational_alert_not_handed_over',
      },
    ]);
  });

  it('never fails its caller when the sign-in check fails', async () => {
    const { deps, logger } = setup(new FakeRateLimiter());

    await expect(
      reportChangedOffer('createCheckoutSession', {
        ...deps,
        getSessionClerkUserId: async () => {
          throw new Error('no Clerk middleware');
        },
      }),
    ).resolves.toBeUndefined();

    expect(logger.errorCalls).toHaveLength(1);
  });
});
