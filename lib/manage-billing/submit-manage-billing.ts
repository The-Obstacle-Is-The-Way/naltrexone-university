// The manage-billing form actions' logic, outside their 'use server' modules
// so a client cannot reach its test seams: an exported server action takes only
// its form data, because a client can call one with any arguments (BUG-324).
// Both billing forms submit here, each with its own redirects (DEBT-528).
import { redirect } from 'next/navigation';
import { logger as appLogger } from '@/lib/logger';
import { runManageBillingAction } from '@/lib/manage-billing/manage-billing-core';
import type {
  CreatePortalSessionFn,
  ManageBillingLogger,
  ManageBillingRedirects,
  RedirectFn,
} from '@/lib/manage-billing/manage-billing-types';
import { ROUTES, toPricingRoute, toSignUpRedirectRoute } from '@/lib/routes';
import { createPortalSession } from '@/src/adapters/controllers/billing-controller';

// Each form's redirects, named here so its action can pass them and the test
// can read them: a 'use server' module can export only async functions.
export const PRICING_MANAGE_BILLING_REDIRECTS: ManageBillingRedirects = {
  failure: toPricingRoute({ portal: 'error' }),
  unauthenticated: toSignUpRedirectRoute(
    toPricingRoute({ reason: 'manage_billing' }),
  ),
};

export const APP_MANAGE_BILLING_REDIRECTS: ManageBillingRedirects = {
  failure: `${ROUTES.APP_BILLING}?error=portal_failed`,
  unauthenticated: toSignUpRedirectRoute(ROUTES.APP_BILLING),
};

export type ManageBillingActionDeps = {
  createPortalSessionFn: CreatePortalSessionFn;
  redirectFn: RedirectFn;
  logger: ManageBillingLogger;
};

export async function submitManageBilling(
  formData: FormData,
  redirects: ManageBillingRedirects,
  deps?: Partial<ManageBillingActionDeps>,
): Promise<void> {
  const rawKey = formData.get('idempotencyKey');
  const idempotencyKey = typeof rawKey === 'string' ? rawKey : undefined;

  return runManageBillingAction({
    createPortalSessionFn: deps?.createPortalSessionFn ?? createPortalSession,
    redirectFn: deps?.redirectFn ?? redirect,
    logger: deps?.logger ?? appLogger,
    redirects,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  });
}
