import {
  ApplicationError,
  subscriptionOfferChangedError,
} from '@/src/application/errors';
import type {
  PaymentGateway,
  TrialPaymentMethodSetupSessionInput,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type {
  RenewalConsentRecordRepository,
  StripeCustomerRepository,
  SubscriptionRepository,
  TrialPaymentMethodSetupOperationRepository,
} from '@/src/application/ports/repositories';
import { requireTimeForTrialCardSetup } from '@/src/application/shared/trial-card-setup';
import type { SubscriptionPlan } from '@/src/domain/value-objects';

export type TrialRenewalTerms = Pick<
  TrialPaymentMethodSetupSessionInput,
  | 'plan'
  | 'amountCents'
  | 'currency'
  | 'frequency'
  | 'disclosureSnapshot'
  | 'disclosureVersion'
  | 'termsVersion'
  | 'termsHash'
  | 'cancellationMethod'
>;

export type CreateTrialPaymentMethodSetupSessionInput = {
  userId: string;
  // BUG-308: prefilled on Stripe's setup page.
  email: string;
  // BUG-411: the user the page showed the terms to. Someone else can be signed
  // in by the time they are accepted.
  termsShownTo: string;
  expectedPlan: SubscriptionPlan;
  // DEBT-414 F03b: the disclosure version the learner was shown.
  expectedDisclosureVersion: string;
  // DEBT-414 F19b: the trial end those terms named.
  expectedTrialEndsAt: Date;
  successUrl: string;
  cancelUrl: string;
};

export type CreateTrialPaymentMethodSetupSessionOutput = { url: string };

export class CreateTrialPaymentMethodSetupSessionUseCase {
  constructor(
    private readonly subscriptions: SubscriptionRepository,
    private readonly stripeCustomers: StripeCustomerRepository,
    private readonly operations: TrialPaymentMethodSetupOperationRepository,
    private readonly renewalConsents: Pick<
      RenewalConsentRecordRepository,
      'hasTrialCheckoutConsent'
    >,
    private readonly payments: PaymentGateway,
    private readonly getRenewalTerms: (
      plan: SubscriptionPlan,
      trialEndsAt: Date,
    ) => TrialRenewalTerms,
    private readonly logger: Logger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(
    input: CreateTrialPaymentMethodSetupSessionInput,
  ): Promise<CreateTrialPaymentMethodSetupSessionOutput> {
    const subscription = await this.subscriptions.findByUserId(input.userId);
    if (subscription?.status !== 'inTrial') {
      throw new ApplicationError(
        'CONFLICT',
        'An unexpired trial is required to add a payment method',
      );
    }
    const trialEndsAt = subscription.currentPeriodEnd;
    requireTimeForTrialCardSetup(trialEndsAt, this.now());
    // BUG-364 (DEBT-414 F22): the trial ends as scheduled, so a card added now
    // would record consent to a renewal that will not happen.
    if (subscription.cancelAtPeriodEnd) {
      throw new ApplicationError(
        'CONFLICT',
        'A trial with a scheduled cancellation cannot add a payment method',
      );
    }

    const [externalSubscriptionId, customer] = await Promise.all([
      this.subscriptions.findExternalSubscriptionIdByUserId(input.userId),
      this.stripeCustomers.findByUserId(input.userId),
    ]);
    if (!externalSubscriptionId || !customer) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Trial billing identifiers are unavailable',
      );
    }

    const terms = this.getRenewalTerms(subscription.plan, trialEndsAt);
    if (terms.plan !== subscription.plan) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Trial renewal terms do not match the subscription plan',
      );
    }
    // A page loaded before the terms or the trial's end changed, or for someone
    // else, would otherwise record consent to text the learner never saw
    // (DEBT-414 F03b and F19b, BUG-411).
    if (
      input.termsShownTo !== input.userId ||
      input.expectedPlan !== subscription.plan ||
      input.expectedDisclosureVersion !== terms.disclosureVersion ||
      input.expectedTrialEndsAt.getTime() !== trialEndsAt.getTime()
    ) {
      throw subscriptionOfferChangedError();
    }

    // DEBT-414 F19b: a card converts the trial to a paid plan, so the consent
    // checkout recorded must name this trial's end. Our row can exist before
    // that consent is stored, so a refusal here can also mean "not yet".
    if (
      !(await this.renewalConsents.hasTrialCheckoutConsent({
        userId: input.userId,
        plan: subscription.plan,
        externalSubscriptionId,
        trialEndsAt,
      }))
    ) {
      throw new ApplicationError(
        'CONFLICT',
        'The trial has no matching consent from checkout',
      );
    }

    const setupInput = {
      userId: input.userId,
      email: input.email,
      externalCustomerId: customer.stripeCustomerId,
      externalSubscriptionId,
      plan: subscription.plan,
      amountCents: terms.amountCents,
      currency: terms.currency,
      frequency: terms.frequency,
      trialEndsAt,
      disclosureSnapshot: terms.disclosureSnapshot,
      disclosureVersion: terms.disclosureVersion,
      termsVersion: terms.termsVersion,
      termsHash: terms.termsHash,
      cancellationMethod: terms.cancellationMethod,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    } satisfies TrialPaymentMethodSetupSessionInput;
    requireTimeForTrialCardSetup(trialEndsAt, this.now());
    const session =
      await this.payments.createTrialPaymentMethodSetupSession(setupInput);

    try {
      await this.operations.createPending({
        sessionId: session.sessionId,
        userId: setupInput.userId,
        stripeCustomerId: setupInput.externalCustomerId,
        stripeSubscriptionId: setupInput.externalSubscriptionId,
        plan: setupInput.plan,
        amountCents: setupInput.amountCents,
        currency: setupInput.currency,
        frequency: setupInput.frequency,
        trialEndsAt: setupInput.trialEndsAt,
        disclosureSnapshot: setupInput.disclosureSnapshot,
        disclosureVersion: setupInput.disclosureVersion,
        termsVersion: setupInput.termsVersion,
        termsHash: setupInput.termsHash,
        cancellationMethod: setupInput.cancellationMethod,
      });
    } catch (error) {
      try {
        this.logger.error(
          {
            sessionId: session.sessionId,
            errorCode: error instanceof ApplicationError ? error.code : null,
          },
          'Failed to persist trial payment-method setup operation',
        );
      } catch {
        // Logging must not replace the persistence failure.
      }
      throw error;
    }

    // Stripe or the pending write can take us into the last minute. Keep the
    // snapshot for the expiry webhook even when we cannot offer the URL.
    requireTimeForTrialCardSetup(trialEndsAt, this.now());
    return { url: session.url };
  }
}
