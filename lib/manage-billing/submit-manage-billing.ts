// The manage-billing form actions' logic, outside their 'use server' modules
// so a client cannot reach its test seams: an exported server action takes only
// its form data, because a client can call one with any arguments (BUG-324).
// Each billing action has its own redirects (DEBT-528).
import { redirect } from 'next/navigation';
import { logger as appLogger } from '@/lib/logger';
import { runManageBillingAction } from '@/lib/manage-billing/manage-billing-core';
import type {
  CreatePortalSessionFn,
  ManageBillingLogger,
  ManageBillingRedirects,
  RedirectFn,
} from '@/lib/manage-billing/manage-billing-types';
import {
  ROUTES,
  toPricingRoute,
  toSignInRedirectRoute,
  toSignUpRedirectRoute,
} from '@/lib/routes';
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
  unauthenticated: toSignInRedirectRoute(ROUTES.APP_BILLING),
};

export type ManageBillingActionDeps = {
  createPortalSessionFn: CreatePortalSessionFn;
  redirectFn: RedirectFn;
  logger: ManageBillingLogger;
};

export async function submitCancelSubscription(
  deps?: Partial<ManageBillingActionDeps>,
): Promise<void> {
  const create = deps?.createPortalSessionFn ?? createPortalSession;
  return runManageBillingAction({
    createPortalSessionFn: () => create({ intent: 'cancel' }),
    redirectFn: deps?.redirectFn ?? redirect,
    logger: deps?.logger ?? appLogger,
    redirects: {
      ...APP_MANAGE_BILLING_REDIRECTS,
      failure: `${ROUTES.APP_BILLING}?error=cancellation_failed`,
    },
  });
}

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
