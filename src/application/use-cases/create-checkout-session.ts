import { canStillOfferTrialEnd } from '@/src/domain/services';
import { isBlockingCheckoutSubscriptionStatus } from '@/src/domain/value-objects';
import {
  ApplicationError,
  isApplicationError,
  subscriptionOfferChangedError,
} from '../errors';
import type { PaymentGateway, RenewalTermsSnapshot } from '../ports/gateways';
import type { Logger } from '../ports/logger';
import type { OperationalAlerts } from '../ports/operational-alerts';
import type {
  StripeCustomerRepository,
  SubscriptionRepository,
} from '../ports/repositories';
import type { TrialOfferSigner } from '../ports/trial-offer-signer';
import { syncCustomerSubscriptionFromProvider } from '../shared/sync-customer-subscription';

export type CreateCheckoutSessionInput = {
  userId: string;
  clerkUserId: string | null;
  email: string;
  plan: 'monthly' | 'annual';
  successUrl: string;
  cancelUrl: string;
  idempotencyKey?: string;
  /** The offer the buyer was shown and accepted. */
  expectedOffer?: {
    /**
     * The user the page showed it to. Someone else can be signed in by the time
     * it is accepted (BUG-411).
     */
    shownTo: string;
    hasTrial: boolean;
    disclosureVersion: string;
    /**
     * DEBT-414 F19b: the exact trial end that was shown, and this app's
     * signature of that offer. Neither is trusted: the signature proves the
     * end is one this app displayed to this buyer.
     */
    trialOffer?: { trialEndsAt: Date; signature: string };
  };
};

export type CreateCheckoutSessionOutput = { url: string };

const STRIPE_CUSTOMER_IDEMPOTENCY_KEY_PREFIX = 'create_stripe_customer';

function toStripeCustomerIdempotencyKey(userId: string): string {
  return `${STRIPE_CUSTOMER_IDEMPOTENCY_KEY_PREFIX}:${userId}`;
}

export class CreateCheckoutSessionUseCase {
  constructor(
    private readonly stripeCustomers: StripeCustomerRepository,
    private readonly subscriptions: SubscriptionRepository,
    private readonly payments: PaymentGateway,
    private readonly logger: Logger,
    private readonly alerts: OperationalAlerts,
    private readonly now: () => Date,
    private readonly getRenewalTerms: (
      plan: 'monthly' | 'annual',
      trialEndsAt: Date | null,
    ) => RenewalTermsSnapshot,
    private readonly trialOfferSigner: TrialOfferSigner,
  ) {}

  private warnOrphanedStripeCustomer(input: {
    userId: string;
    canonicalStripeCustomerId: string;
    orphanedStripeCustomerId: string;
  }): void {
    try {
      this.logger.warn(
        input,
        'Discarded orphaned Stripe customer created during concurrent mapping race',
      );
    } catch {
      // Logging must not change checkout behavior.
    }
  }

  private async getOrCreateStripeCustomerId(input: {
    userId: string;
    clerkUserId: string | null;
    email: string;
  }): Promise<string> {
    const existing = await this.stripeCustomers.findByUserId(input.userId);
    if (existing) return existing.stripeCustomerId;

    if (!input.clerkUserId) {
      throw new ApplicationError('INTERNAL_ERROR', 'Clerk user id is required');
    }

    const created = await this.payments.createCustomer(
      {
        userId: input.userId,
        clerkUserId: input.clerkUserId,
        email: input.email,
      },
      { idempotencyKey: toStripeCustomerIdempotencyKey(input.userId) },
    );

    let conflictError: ApplicationError | null = null;

    try {
      await this.stripeCustomers.insert(
        input.userId,
        created.externalCustomerId,
      );
      return created.externalCustomerId;
    } catch (error) {
      if (!isApplicationError(error) || error.code !== 'CONFLICT') {
        throw error;
      }

      conflictError = error;
    }

    const winner = await this.stripeCustomers.findByUserId(input.userId);
    if (!winner) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Stripe customer mapping disappeared after conflict',
        undefined,
        conflictError ? { cause: conflictError } : undefined,
      );
    }

    this.warnOrphanedStripeCustomer({
      userId: input.userId,
      canonicalStripeCustomerId: winner.stripeCustomerId,
      orphanedStripeCustomerId: created.externalCustomerId,
    });

    return winner.stripeCustomerId;
  }

  async execute(
    input: CreateCheckoutSessionInput,
  ): Promise<CreateCheckoutSessionOutput> {
    const subscription = await this.subscriptions.findByUserId(input.userId);
    if (
      subscription &&
      subscription.currentPeriodEnd > this.now() &&
      isBlockingCheckoutSubscriptionStatus(subscription.status)
    ) {
      throw new ApplicationError(
        'ALREADY_SUBSCRIBED',
        'Subscription already exists for this user',
      );
    }

    const { renewalTerms, trialEndsAt } = this.acceptDisplayedOffer(
      input,
      subscription === null,
    );

    const stripeCustomerId = await this.getOrCreateStripeCustomerId({
      userId: input.userId,
      clerkUserId: input.clerkUserId,
      email: input.email,
    });

    const baseCheckoutSessionInput = {
      userId: input.userId,
      externalCustomerId: stripeCustomerId,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      ...renewalTerms,
    };
    const checkoutSessionInput =
      trialEndsAt === null
        ? baseCheckoutSessionInput
        : { ...baseCheckoutSessionInput, trialEndsAt };

    try {
      return input.idempotencyKey
        ? await this.payments.createCheckoutSession(checkoutSessionInput, {
            idempotencyKey: input.idempotencyKey,
          })
        : await this.payments.createCheckoutSession(checkoutSessionInput);
    } catch (error) {
      // BUG-321: our database showed no current subscription, yet Stripe
      // refused because the customer holds one. Record it, so the page shows
      // the truth, then refuse as before.
      if (isApplicationError(error) && error.code === 'ALREADY_SUBSCRIBED') {
        await this.recordSubscriptionStripeHolds(
          input.userId,
          stripeCustomerId,
        );
      }
      throw error;
    }
  }

  /**
   * The terms to check out with: exactly those this buyer was shown. Anything
   * else refuses, so the page shows the current offer and asks again. A trial
   * must also still leave seven full days after the latest it could start
   * (DEBT-414 F19b), so a page left open too long refuses too.
   */
  private acceptDisplayedOffer(
    input: CreateCheckoutSessionInput,
    trialDue: boolean,
  ): { renewalTerms: RenewalTermsSnapshot; trialEndsAt: Date | null } {
    const { expectedOffer } = input;
    const trialOffer = trialDue ? expectedOffer?.trialOffer : undefined;
    if (
      (trialDue && !trialOffer) ||
      (expectedOffer &&
        (expectedOffer.hasTrial !== trialDue ||
          expectedOffer.shownTo !== input.userId))
    ) {
      throw subscriptionOfferChangedError();
    }

    const trialEndsAt = trialOffer?.trialEndsAt ?? null;
    const renewalTerms = this.getRenewalTerms(input.plan, trialEndsAt);
    if (renewalTerms.plan !== input.plan) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Checkout renewal terms do not match the selected plan',
      );
    }
    if (
      expectedOffer &&
      expectedOffer.disclosureVersion !== renewalTerms.disclosureVersion
    ) {
      throw subscriptionOfferChangedError();
    }
    if (
      trialOffer &&
      (!this.trialOfferSigner.verify(
        {
          ...renewalTerms,
          userId: input.userId,
          trialEndsAt: trialOffer.trialEndsAt,
        },
        trialOffer.signature,
      ) ||
        !canStillOfferTrialEnd(trialOffer.trialEndsAt, this.now()))
    ) {
      throw subscriptionOfferChangedError();
    }
    return { renewalTerms, trialEndsAt };
  }

  private async recordSubscriptionStripeHolds(
    userId: string,
    externalCustomerId: string,
  ): Promise<void> {
    try {
      await syncCustomerSubscriptionFromProvider({
        userId,
        externalCustomerId,
        payments: this.payments,
        subscriptions: this.subscriptions,
      });
    } catch (error) {
      // The refusal still stands, and the page offers the billing portal. The
      // application code identifies the failure without provider response text.
      try {
        this.logger.error(
          {
            userId,
            errorCode: isApplicationError(error) ? error.code : null,
          },
          'Could not record the subscription Stripe holds for a refused checkout',
        );
      } catch {
        // Logging must not change the checkout's answer.
      }
      // DEBT-505: the subscription Stripe holds is still unrecorded here, so
      // a person must reconcile it. The port never rejects.
      await this.alerts.raise({
        kind: 'checkout_stripe_holds_unrecorded',
        count: 1,
      });
    }
  }
}
