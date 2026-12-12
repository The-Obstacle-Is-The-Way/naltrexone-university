'use server';

import {
  PRICING_MANAGE_BILLING_REDIRECTS,
  submitManageBilling,
} from '@/lib/manage-billing/submit-manage-billing';

export async function manageBillingAction(formData: FormData): Promise<void> {
  // BUG-324: a client chooses this argument, and only a submitted form gives
  // FormData. Anything else is not from our page, so do nothing and log
  // nothing.
  if (!(formData instanceof FormData)) return;
  return submitManageBilling(formData, PRICING_MANAGE_BILLING_REDIRECTS);
}
