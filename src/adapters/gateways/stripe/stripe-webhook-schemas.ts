import { z } from 'zod';
import { DATED_TRIAL_CHECKOUT_VARIANT } from './stripe-dated-trial';

const stripeSubscriptionRefSchema = z.union([
  z.string(),
  z.object({ id: z.string() }).passthrough(),
]);

// A Stripe Unix timestamp that converts to a valid Date: a whole number of
// seconds from the epoch within the ECMAScript Date range (±8.64e15 ms).
// Anything else must fail here as an invalid payload, not later as an
// Invalid Date inside a write (#1167 review).
export const STRIPE_TIMESTAMP_MAX_SECONDS = 8_640_000_000_000;
export const stripeTimestampSchema = z
  .number()
  .int()
  .min(0)
  .max(STRIPE_TIMESTAMP_MAX_SECONDS);

export const stripeSubscriptionItemSchema = z
  .object({
    current_period_end: stripeTimestampSchema,
    price: z.object({
      id: z.string(),
    }),
  })
  .passthrough();

export const stripeSubscriptionSchema = z
  .object({
    id: z.string(),
    customer: z.string(),
    status: z.string(),
    cancel_at_period_end: z.boolean(),
    // DEBT-414 F04: Stripe always sends cancel_at, null when nothing is
    // scheduled; the Billing portal schedules cancellation through it.
    cancel_at: stripeTimestampSchema.nullable().optional(),
    // DEBT-414 F19b: the trial Stripe actually ran; null without one.
    trial_start: stripeTimestampSchema.nullable().optional(),
    trial_end: stripeTimestampSchema.nullable().optional(),
    start_date: stripeTimestampSchema,
    billing_cycle_anchor: stripeTimestampSchema,
    metadata: z.record(z.string(), z.string()).optional(),
    items: z.object({
      data: z.array(stripeSubscriptionItemSchema).min(1),
    }),
  })
  .passthrough();

export const stripeCheckoutSessionSchema = z
  .object({
    subscription: stripeSubscriptionRefSchema.nullable().optional(),
  })
  .passthrough();

export const stripeSubscriptionCheckoutConsentSessionSchema = z
  .object({
    id: z.string().min(1),
    mode: z.literal('subscription'),
    customer: stripeSubscriptionRefSchema,
    client_reference_id: z.string().min(1),
    subscription: stripeSubscriptionRefSchema,
    consent: z.object({
      terms_of_service: z.literal('accepted'),
    }),
    metadata: z
      .object({
        checkout_variant: z.union([
          z.literal('standard'),
          // A trial sold before offers named the exact end.
          z.string().regex(/^trial:\d+$/),
          z.literal(DATED_TRIAL_CHECKOUT_VARIANT),
        ]),
        // DEBT-414 F19b: the exact trial end the buyer was shown, in seconds.
        renewal_trial_end: z
          .string()
          .regex(/^[1-9]\d*$/)
          .refine((value) => Number(value) <= STRIPE_TIMESTAMP_MAX_SECONDS)
          .optional(),
        renewal_user_id: z.string().min(1),
        renewal_plan: z.enum(['monthly', 'annual']),
        renewal_amount_cents: z.string().regex(/^[1-9]\d*$/),
        renewal_currency: z.literal('usd'),
        renewal_frequency: z.enum(['month', 'year']),
        // DEBT-414 F15: the consent text travels verbatim, or, when it is
        // longer than Stripe's 500-character metadata value limit, as its
        // SHA-256 for the webhook to verify against the disclosure registry.
        renewal_disclosure_snapshot: z.string().min(1).optional(),
        renewal_disclosure_hash: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
        renewal_disclosure_version: z.string().min(1),
        renewal_terms_version: z.string().min(1),
        renewal_terms_hash: z.string().min(1),
        renewal_cancellation_method: z.string().min(1),
      })
      .strict()
      .refine(
        (metadata) =>
          (metadata.renewal_disclosure_snapshot === undefined) !==
          (metadata.renewal_disclosure_hash === undefined),
        {
          message:
            'Consent metadata must carry exactly one of the disclosure text and its hash',
        },
      )
      .refine(
        (metadata) => {
          const isDatedTrial =
            metadata.checkout_variant === DATED_TRIAL_CHECKOUT_VARIANT;
          return (
            isDatedTrial === (metadata.renewal_trial_end !== undefined) &&
            (!isDatedTrial || metadata.renewal_disclosure_hash !== undefined)
          );
        },
        {
          message:
            'Consent metadata for a trial with an exact end must carry that end and the hash of its text, and no other may name an end',
        },
      ),
  })
  .passthrough();

const stripeExpandableIdSchema = z.union([
  z.string().min(1),
  z.object({ id: z.string().min(1) }).passthrough(),
]);

const stripeTrialPaymentMethodSetupMetadataSchema = z
  .object({
    consent_user_id: z.string().min(1),
    consent_customer_id: z.string().min(1),
    consent_subscription_id: z.string().min(1),
    consent_plan: z.enum(['monthly', 'annual']),
    consent_amount_cents: z.string().regex(/^[1-9]\d*$/),
    consent_currency: z.literal('usd'),
    consent_frequency: z.enum(['month', 'year']),
    consent_trial_ends_at: z.iso.datetime({ offset: true }),
    consent_disclosure_version: z.string().min(1),
    consent_terms_version: z.string().min(1),
    consent_terms_hash: z.string().min(1),
    consent_state_signature: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

const stripeTrialPaymentMethodSetupSessionBaseSchema = z.object({
  id: z.string().min(1),
  mode: z.literal('setup'),
  metadata: stripeTrialPaymentMethodSetupMetadataSchema,
});

export const stripeTrialPaymentMethodSetupSessionSchema =
  stripeTrialPaymentMethodSetupSessionBaseSchema
    .extend({
      setup_intent: stripeExpandableIdSchema,
      consent: z.object({
        terms_of_service: z.literal('accepted'),
      }),
    })
    .passthrough();

export const stripeExpiredTrialPaymentMethodSetupSessionSchema =
  stripeTrialPaymentMethodSetupSessionBaseSchema.passthrough();

// BUG-310: only a card that Stripe saved becomes a trial's renewal method.
export const stripeSetupIntentSchema = z
  .object({
    id: z.string().min(1),
    status: z.literal('succeeded'),
    payment_method: z
      .object({ id: z.string().min(1), type: z.literal('card') })
      .passthrough(),
  })
  .passthrough();

const stripeInvoiceSubscriptionRefSchema = z
  .object({
    parent: z
      .object({
        subscription_details: z
          .object({
            subscription: stripeSubscriptionRefSchema.nullable().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

// Clover invoice events moved the subscription ref under parent; keep root
// support for Checkout Session payloads and older compatible invoice shapes.
export const stripeEventWithSubscriptionRefSchema =
  stripeCheckoutSessionSchema.merge(stripeInvoiceSubscriptionRefSchema);

export type StripeEventWithSubscriptionRef = z.infer<
  typeof stripeEventWithSubscriptionRefSchema
>;

export type StripeSubscriptionRef = z.infer<typeof stripeSubscriptionRefSchema>;

export function extractSubscriptionRef(
  payload: StripeEventWithSubscriptionRef,
): StripeSubscriptionRef | null {
  return (
    payload.parent?.subscription_details?.subscription ??
    payload.subscription ??
    null
  );
}

export const subscriptionEventTypes = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.trial_will_end',
  'customer.subscription.pending_update_applied',
  'customer.subscription.pending_update_expired',
]);
