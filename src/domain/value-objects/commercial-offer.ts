import type { SubscriptionPlan } from './subscription-plan';

// The current offer. Published terms and past consents keep their own values.
export const PLAN_AMOUNT_CENTS = {
  monthly: 2900,
  annual: 19900,
} as const satisfies Record<SubscriptionPlan, number>;

export const TRIAL_DAYS = 7;
export const SUPPORT_EMAIL = 'support@addictionboards.com';
