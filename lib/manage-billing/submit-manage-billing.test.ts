import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '@/src/adapters/controllers/action-result';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import type {
  CreatePortalSessionFn,
  ManageBillingRedirects,
} from './manage-billing-types';
import {
  APP_MANAGE_BILLING_REDIRECTS,
  PRICING_MANAGE_BILLING_REDIRECTS,
  submitManageBilling,
} from './submit-manage-billing';

class RedirectError extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`);
  }
}

const redirectFn = (url: string): never => {
  throw new RedirectError(url);
};

const PORTAL_URL = 'https://stripe.test/portal';
const IDEMPOTENCY_KEY = '11111111-1111-1111-1111-111111111111';

function submit(
  redirects: ManageBillingRedirects,
  createPortalSessionFn: CreatePortalSessionFn,
  formData = new FormData(),
  logger = new FakeLogger(),
) {
  return submitManageBilling(formData, redirects, {
    createPortalSessionFn,
    redirectFn,
    logger,
  });
}

// The paths are literals on purpose: production reads the route constants, so
// a test that read them too would pass with a wrong constant.
describe.each([
  {
    route: 'pricing',
    redirects: PRICING_MANAGE_BILLING_REDIRECTS,
    failure: '/pricing?portal=error',
    unauthenticated:
      '/sign-up?redirect_url=%2Fpricing%3Freason%3Dmanage_billing',
  },
  {
    route: 'app billing',
    redirects: APP_MANAGE_BILLING_REDIRECTS,
    failure: '/app/billing?error=portal_failed',
    unauthenticated: '/sign-up?redirect_url=%2Fapp%2Fbilling',
  },
])(
  'submitManageBilling with the $route redirects',
  ({ redirects, failure, unauthenticated }) => {
    it('redirects to the Stripe portal when portal session creation succeeds', async () => {
      await expect(
        submit(redirects, async () => ok({ url: PORTAL_URL })),
      ).rejects.toMatchObject({ url: PORTAL_URL });
    });

    it('sends a signed-out user to sign-up, to return to the page they left', async () => {
      await expect(
        submit(redirects, async () => err('UNAUTHENTICATED', 'Not signed in')),
      ).rejects.toMatchObject({ url: unauthenticated });
    });

    it("redirects to the route's failure page when portal session creation fails", async () => {
      await expect(
        submit(redirects, async () => err('INTERNAL_ERROR', 'Boom')),
      ).rejects.toMatchObject({ url: failure });
    });

    it("logs once and redirects to the route's failure page when portal session creation throws", async () => {
      const logger = new FakeLogger();

      await expect(
        submit(
          redirects,
          async () => {
            throw new Error('network');
          },
          new FormData(),
          logger,
        ),
      ).rejects.toMatchObject({ url: failure });
      expect(logger.errorCalls).toHaveLength(1);
    });

    it('passes idempotencyKey from form data to the portal controller', async () => {
      const createPortalSessionFn = vi.fn<CreatePortalSessionFn>(async () =>
        ok({ url: PORTAL_URL }),
      );
      const formData = new FormData();
      formData.set('idempotencyKey', IDEMPOTENCY_KEY);

      await expect(
        submit(redirects, createPortalSessionFn, formData),
      ).rejects.toMatchObject({ url: PORTAL_URL });
      expect(createPortalSessionFn).toHaveBeenCalledWith({
        idempotencyKey: IDEMPOTENCY_KEY,
      });
    });
  },
);

describe('submitManageBilling', () => {
  it('sends no idempotencyKey when the form has none', async () => {
    const createPortalSessionFn = vi.fn<CreatePortalSessionFn>(async () =>
      ok({ url: PORTAL_URL }),
    );

    await expect(
      submit(PRICING_MANAGE_BILLING_REDIRECTS, createPortalSessionFn),
    ).rejects.toMatchObject({ url: PORTAL_URL });
    expect(createPortalSessionFn).toHaveBeenCalledWith({});
  });

  it('sends no idempotencyKey when the field is a file, not text', async () => {
    const createPortalSessionFn = vi.fn<CreatePortalSessionFn>(async () =>
      ok({ url: PORTAL_URL }),
    );
    const formData = new FormData();
    formData.set('idempotencyKey', new Blob(['x']), 'key.txt');

    await expect(
      submit(PRICING_MANAGE_BILLING_REDIRECTS, createPortalSessionFn, formData),
    ).rejects.toMatchObject({ url: PORTAL_URL });
    expect(createPortalSessionFn).toHaveBeenCalledWith({});
  });
});
