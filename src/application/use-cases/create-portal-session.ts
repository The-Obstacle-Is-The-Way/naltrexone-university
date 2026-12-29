import { isEntitled } from '@/src/domain/services';
import { ApplicationError } from '../errors';
import type {
  CreatePortalSessionInput,
  CreatePortalSessionOutput,
} from '../ports/billing';
import type {
  PaymentGateway,
  PortalProfile,
  SubscriptionObservation,
} from '../ports/gateways';
import type {
  StripeCustomerRepository,
  SubscriptionRepository,
} from '../ports/repositories';

export type { CreatePortalSessionInput, CreatePortalSessionOutput };

export class CreatePortalSessionUseCase {
  constructor(
    private readonly stripeCustomers: StripeCustomerRepository,
    private readonly subscriptions: SubscriptionRepository,
    private readonly payments: PaymentGateway,
    private readonly now: () => Date,
  ) {}

  async execute(
    input: CreatePortalSessionInput,
  ): Promise<CreatePortalSessionOutput> {
    if (input.intent === 'cancel') {
      return this.openCancellationReview(input);
    }

    const stripeCustomer = await this.stripeCustomers.findByUserId(
      input.userId,
    );
    if (!stripeCustomer) {
      throw new ApplicationError('NOT_FOUND', 'Stripe customer not found');
    }

    // A trial, or a subscription not yet recorded, fails closed to the
    // trial profile.
    const subscription = await this.subscriptions.findByUserId(input.userId);
    const profile: PortalProfile =
      subscription === null || subscription.status === 'inTrial'
        ? 'trial'
        : 'paid';

    const portalSessionInput = {
      externalCustomerId: stripeCustomer.stripeCustomerId,
      returnUrl: input.returnUrl,
      profile,
    };

    if (input.idempotencyKey) {
      return this.payments.createPortalSession(portalSessionInput, {
        idempotencyKey: input.idempotencyKey,
      });
    }

    return this.payments.createPortalSession(portalSessionInput);
  }

  private async openCancellationReview({
    userId,
    returnUrl,
  }: CreatePortalSessionInput): Promise<CreatePortalSessionOutput> {
    const externalSubscriptionId =
      await this.subscriptions.findExternalSubscriptionIdByUserId(userId);
    if (!externalSubscriptionId) {
      throw new ApplicationError('NOT_FOUND', 'Subscription not found');
    }

    const live = await this.payments.readSubscription({
      externalSubscriptionId,
    });
    if (
      live.externalSubscriptionId !== externalSubscriptionId ||
      live.userId !== userId ||
      live.cancelAtPeriodEnd
    ) {
      throw new ApplicationError(
        'CONFLICT',
        'Subscription is no longer available for cancellation',
      );
    }

    await this.requireCurrentSubscription(live);
    const session = await this.payments.createPortalSession({
      externalCustomerId: live.externalCustomerId,
      cancelSubscriptionId: externalSubscriptionId,
      returnUrl,
      profile: live.status === 'inTrial' ? 'trial' : 'paid',
    });
    // The local mapping can change during either provider call. Never hand
    // out a session for a customer the learner no longer owns.
    await this.requireCurrentSubscription(live);
    return session;
  }

  private async requireCurrentSubscription(
    live: SubscriptionObservation,
  ): Promise<void> {
    const [customer, local] = await Promise.all([
      this.stripeCustomers.findByUserId(live.userId),
      this.subscriptions.findByExternalSubscriptionId(
        live.externalSubscriptionId,
      ),
    ]);
    if (
      !customer ||
      customer.stripeCustomerId !== live.externalCustomerId ||
      !local ||
      local.userId !== live.userId ||
      local.plan !== live.plan ||
      local.status !== live.status ||
      local.currentPeriodEnd.getTime() !== live.currentPeriodEnd.getTime() ||
      local.cancelAtPeriodEnd ||
      !isEntitled(local, this.now())
    ) {
      throw new ApplicationError(
        'CONFLICT',
        'Subscription changed. Refresh Billing before trying again.',
      );
    }
  }
}
