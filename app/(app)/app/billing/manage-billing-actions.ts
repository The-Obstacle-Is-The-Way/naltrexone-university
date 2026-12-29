'use server';

import {
  APP_MANAGE_BILLING_REDIRECTS,
  submitCancelSubscription,
  submitManageBilling,
} from '@/lib/manage-billing/submit-manage-billing';

export async function cancelSubscriptionAction(
  formData: FormData,
): Promise<void> {
  if (!(formData instanceof FormData)) return;
  // The action fixes the intent. No browser field selects a subscription.
  return submitCancelSubscription();
}

export async function manageBillingAction(formData: FormData): Promise<void> {
  // BUG-324: a client chooses this argument, and only a submitted form gives
  // FormData. Anything else is not from our page, so do nothing and log
  // nothing.
  if (!(formData instanceof FormData)) return;
  return submitManageBilling(formData, APP_MANAGE_BILLING_REDIRECTS);
}
