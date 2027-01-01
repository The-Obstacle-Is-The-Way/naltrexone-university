import 'server-only';

import { z } from 'zod';
import { createDepsResolver, loadAppContainer } from '@/lib/controller-helpers';
import { ROUTES } from '@/lib/routes';
import {
  CHECKOUT_SESSION_RATE_LIMIT,
  PORTAL_SESSION_RATE_LIMIT,
} from '@/src/adapters/shared/rate-limits';
import {
  zDisclosureVersion,
  zTrialOfferSignature,
  zUuid,
} from '@/src/adapters/shared/zod-schemas';
import { ApplicationError } from '@/src/application/errors';
import type {
  AuthGateway,
  RateLimiter,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { IdempotencyKeyRepository } from '@/src/application/ports/repositories';
import { requireTimeForTrialCardSetup } from '@/src/application/shared/trial-card-setup';
import type {
  CreateCheckoutSessionInput,
  CreateCheckoutSessionOutput,
  CreatePortalSessionInput,
  CreatePortalSessionOutput,
  CreateTrialPaymentMethodSetupSessionInput,
  CreateTrialPaymentMethodSetupSessionOutput,
} from '@/src/application/use-cases';
import { createAction } from './create-action';
import { executeIdempotent } from './shared/execute-idempotent';
import {
  IdempotentActionNames,
  shouldCacheCheckoutSessionError,
  shouldCachePortalSessionError,
  shouldCacheTrialPaymentMethodSetupSessionError,
} from './shared/idempotency-error-policy';

const zSubscriptionPlan = z.enum(['monthly', 'annual']);
const zIdempotencyKey = zUuid;

const CreateCheckoutSessionInputSchema = z
  .object({
    plan: zSubscriptionPlan,
    idempotencyKey: zIdempotencyKey.optional(),
    expectedOffer: z
      .object({
        // BUG-411: the user the page showed it to.
        shownTo: zUuid,
        hasTrial: z.boolean(),
        disclosureVersion: zDisclosureVersion,
        // DEBT-414 F19b: absent from a paid offer, and from a form that a
        // release before dated trials rendered, which the use case refuses.
        trialOffer: z
          .object({
            trialEndsAt: z.date(),
            signature: zTrialOfferSignature,
          })
          .strict()
          .optional(),
      })
      .strict(),
    // DEBT-414 F03: the separate, affirmative renewal opt-in.
    renewalOptIn: z.literal(true),
  })
  .strict();

const CreatePortalSessionInputSchema = z
  .object({
    intent: z.literal('cancel').optional(),
    idempotencyKey: zIdempotencyKey.optional(),
  })
  .strict();

const CreateTrialPaymentMethodSetupSessionInputSchema = z
  .object({
    idempotencyKey: zIdempotencyKey.optional(),
    // DEBT-414 F03b: the add-card terms the learner was shown, with the trial
    // end they name (F19b), and the same separate, affirmative renewal opt-in
    // as checkout. BUG-411: the user the page showed them to.
    termsShownTo: zUuid,
    expectedPlan: zSubscriptionPlan,
    expectedDisclosureVersion: zDisclosureVersion,
    expectedTrialEndsAt: z.date(),
    renewalOptIn: z.literal(true),
  })
  .strict();

const CreateCheckoutSessionOutputSchema = z
  .object({
    url: z.string().min(1),
  })
  .strict();

const CreatePortalSessionOutputSchema = z
  .object({
    url: z.string().min(1),
  })
  .strict();

const CreateTrialPaymentMethodSetupSessionOutputSchema = z
  .object({
    url: z.string().min(1),
  })
  .strict();

export type {
  CreateCheckoutSessionOutput,
  CreatePortalSessionOutput,
  CreateTrialPaymentMethodSetupSessionOutput,
} from '@/src/application/use-cases';

export type BillingControllerDeps = {
  authGateway: AuthGateway;
  logger: Logger;
  createCheckoutSessionUseCase: {
    execute: (
      input: CreateCheckoutSessionInput,
    ) => Promise<CreateCheckoutSessionOutput>;
  };
  createPortalSessionUseCase: {
    execute: (
      input: CreatePortalSessionInput,
    ) => Promise<CreatePortalSessionOutput>;
  };
  createTrialPaymentMethodSetupSessionUseCase: {
    execute: (
      input: CreateTrialPaymentMethodSetupSessionInput,
    ) => Promise<CreateTrialPaymentMethodSetupSessionOutput>;
  };
  idempotencyKeyRepository: IdempotencyKeyRepository;
  rateLimiter: RateLimiter;
  getClerkUserId: () => Promise<string | null>;
  appUrl: string;
  now: () => Date;
};

type BillingControllerContainer = {
  createBillingControllerDeps: () => BillingControllerDeps;
};

const getDeps = createDepsResolver<
  BillingControllerDeps,
  BillingControllerContainer
>((container) => container.createBillingControllerDeps(), loadAppContainer);

function toSuccessUrl(appUrl: string): string {
  const base = new URL(ROUTES.CHECKOUT_SUCCESS, appUrl);
  return `${base.toString()}?session_id={CHECKOUT_SESSION_ID}`;
}

function toCancelUrl(appUrl: string): string {
  const url = new URL(ROUTES.PRICING, appUrl);
  url.searchParams.set('checkout', 'cancel');
  return url.toString();
}

function toBillingReturnUrl(appUrl: string): string {
  return new URL(ROUTES.APP_BILLING, appUrl).toString();
}

function toTrialPaymentMethodReturnUrl(
  appUrl: string,
  outcome: 'success' | 'cancel',
): string {
  const url = new URL(ROUTES.APP_BILLING, appUrl);
  url.searchParams.set('trial_payment_method', outcome);
  // Billing reads saved-card state for the authenticated account. It never
  // consumes a Checkout Session ID, so do not expose one in the return URL.
  return url.toString();
}

// DEBT-503 item 1: pages read the stored email, but a Stripe session sends it
// outside the app, so the email comes from Clerk here. This runs inside the
// session factory, after the rate limit and the idempotency replay, so a
// refused or replayed request spends none of Clerk's allowance.
async function requireCurrentEmailFor(
  d: BillingControllerDeps,
  userId: string,
): Promise<string> {
  const current = await d.authGateway.requireUser({ currentEmail: true });
  if (current.id !== userId) {
    throw new ApplicationError(
      'CONFLICT',
      'The signed-in account changed during this request',
    );
  }
  return current.email;
}

export const createTrialPaymentMethodSetupSession = createAction({
  action: 'createTrialPaymentMethodSetupSession',
  schema: CreateTrialPaymentMethodSetupSessionInputSchema,
  getDeps,
  execute: async (input, d) => {
    const user = await d.authGateway.requireUser();
    // As checkout does, a replay is scoped to the displayed terms, so other
    // terms always reach the use case's current-terms check.
    const {
      termsShownTo,
      expectedPlan,
      expectedDisclosureVersion,
      expectedTrialEndsAt,
    } = input;
    const idempotencyKey = input.idempotencyKey
      ? [
          input.idempotencyKey,
          termsShownTo,
          expectedPlan,
          expectedDisclosureVersion,
          expectedTrialEndsAt.getTime(),
        ].join(':')
      : input.idempotencyKey;

    async function createNewSession(): Promise<CreateTrialPaymentMethodSetupSessionOutput> {
      const setupInput = {
        userId: user.id,
        email: await requireCurrentEmailFor(d, user.id),
        termsShownTo,
        expectedPlan,
        expectedDisclosureVersion,
        expectedTrialEndsAt,
        successUrl: toTrialPaymentMethodReturnUrl(d.appUrl, 'success'),
        cancelUrl: toTrialPaymentMethodReturnUrl(d.appUrl, 'cancel'),
      } as const;

      return d.createTrialPaymentMethodSetupSessionUseCase.execute(setupInput);
    }

    async function enforceSetupRateLimit(): Promise<void> {
      const rateLimit = await d.rateLimiter.limit({
        key: `${IdempotentActionNames.TrialPaymentMethodSetup}:${user.id}`,
        ...CHECKOUT_SESSION_RATE_LIMIT,
      });
      if (!rateLimit.success) {
        throw new ApplicationError(
          'RATE_LIMITED',
          `Too many payment-method setup attempts. Try again in ${rateLimit.retryAfterSeconds}s.`,
        );
      }
    }

    const session = await executeIdempotent({
      d,
      userId: user.id,
      action: IdempotentActionNames.TrialPaymentMethodSetup,
      idempotencyKey,
      outputSchema: CreateTrialPaymentMethodSetupSessionOutputSchema,
      beforeExecute: enforceSetupRateLimit,
      shouldCacheError: shouldCacheTrialPaymentMethodSetupSessionError,
      execute: createNewSession,
    });
    // A cached URL skips the use case, and storing a new one takes time.
    requireTimeForTrialCardSetup(expectedTrialEndsAt, d.now());
    return session;
  },
});

export const createCheckoutSession = createAction({
  action: 'createCheckoutSession',
  schema: CreateCheckoutSessionInputSchema,
  getDeps,
  execute: async (input, d) => {
    const user = await d.authGateway.requireUser();
    const { plan } = input;
    const { trialOffer, ...displayedOffer } = input.expectedOffer;
    const expectedOffer = {
      ...displayedOffer,
      ...(trialOffer ? { trialOffer } : {}),
    };
    const idempotencyKey = input.idempotencyKey
      ? [
          input.idempotencyKey,
          plan,
          expectedOffer.shownTo,
          expectedOffer.hasTrial ? 'trial' : 'standard',
          expectedOffer.disclosureVersion,
          // DEBT-414 F19b: another trial end is another offer.
          ...(trialOffer ? [trialOffer.trialEndsAt.getTime()] : []),
        ].join(':')
      : input.idempotencyKey;

    async function createNewSession(): Promise<CreateCheckoutSessionOutput> {
      const checkoutSessionInput = {
        userId: user.id,
        clerkUserId: await d.getClerkUserId(),
        email: await requireCurrentEmailFor(d, user.id),
        plan,
        expectedOffer,
        successUrl: toSuccessUrl(d.appUrl),
        cancelUrl: toCancelUrl(d.appUrl),
      } as const;

      return d.createCheckoutSessionUseCase.execute(
        idempotencyKey
          ? { ...checkoutSessionInput, idempotencyKey }
          : checkoutSessionInput,
      );
    }

    async function enforceCheckoutRateLimit(): Promise<void> {
      const checkoutRateLimit = await d.rateLimiter.limit({
        key: `${IdempotentActionNames.Checkout}:${user.id}`,
        ...CHECKOUT_SESSION_RATE_LIMIT,
      });
      if (!checkoutRateLimit.success) {
        throw new ApplicationError(
          'RATE_LIMITED',
          `Too many checkout attempts. Try again in ${checkoutRateLimit.retryAfterSeconds}s.`,
        );
      }
    }

    return executeIdempotent({
      d,
      userId: user.id,
      action: IdempotentActionNames.Checkout,
      idempotencyKey,
      outputSchema: CreateCheckoutSessionOutputSchema,
      beforeExecute: enforceCheckoutRateLimit,
      shouldCacheError: shouldCacheCheckoutSessionError,
      execute: createNewSession,
    });
  },
});

export const createPortalSession = createAction({
  action: 'createPortalSession',
  schema: CreatePortalSessionInputSchema,
  getDeps,
  execute: async (input, d) => {
    const user = await d.authGateway.requireUser();
    // A review must check the current owner every time, even if a caller
    // supplies a key that already has a cached management URL.
    const idempotencyKey =
      input.intent === 'cancel' ? undefined : input.idempotencyKey;

    async function createNewSession(): Promise<CreatePortalSessionOutput> {
      const portalSessionInput = {
        ...(input.intent ? { intent: input.intent } : {}),
        userId: user.id,
        returnUrl: toBillingReturnUrl(d.appUrl),
      } as const;

      const result = await d.createPortalSessionUseCase.execute(
        idempotencyKey
          ? { ...portalSessionInput, idempotencyKey }
          : portalSessionInput,
      );

      return CreatePortalSessionOutputSchema.parse(result);
    }

    async function enforcePortalRateLimit(): Promise<void> {
      const portalRateLimit = await d.rateLimiter.limit({
        key: `${IdempotentActionNames.Portal}:${user.id}`,
        ...PORTAL_SESSION_RATE_LIMIT,
      });
      if (!portalRateLimit.success) {
        throw new ApplicationError(
          'RATE_LIMITED',
          `Too many billing portal attempts. Try again in ${portalRateLimit.retryAfterSeconds}s.`,
        );
      }
    }

    return executeIdempotent({
      d,
      userId: user.id,
      action: IdempotentActionNames.Portal,
      idempotencyKey,
      outputSchema: CreatePortalSessionOutputSchema,
      beforeExecute: enforcePortalRateLimit,
      shouldCacheError: shouldCachePortalSessionError,
      execute: createNewSession,
    });
  },
});
