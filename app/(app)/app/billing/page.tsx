import type { Metadata } from 'next';
import {
  cancelSubscriptionAction,
  manageBillingAction,
} from '@/app/(app)/app/billing/manage-billing-actions';
import { awaitRequestBoundary } from '@/app/(app)/app/request-boundary';
import { ErrorCard } from '@/components/error-card';
import { Card } from '@/components/ui/card';
import { REFUSED_TRIAL_CARD_NOTICES } from '@/lib/refused-trial-card-notices';
import { normalizeSearchParam } from '@/lib/search-params';
import { SUPPORT_EMAIL } from '@/lib/support';
import type { AuthGateway } from '@/src/application/ports/gateways';
import type { SubscriptionRepository } from '@/src/application/ports/repositories';
import type {
  CheckTrialCardSetupUseCase,
  CheckTrialSavedCardUseCase,
} from '@/src/application/ports/use-cases';
import type { Subscription } from '@/src/domain/entities';
import { canStillSaveTrialCard, isEntitled } from '@/src/domain/services';
import { BillingContent, type BillingContentProps } from './billing-content';

export { BillingContent, type BillingContentProps };

export const maxDuration = 30;

export const metadata: Metadata = {
  title: 'Billing - Addiction Boards',
};

export type BillingPageDeps = {
  authGateway: AuthGateway;
  subscriptionRepository: SubscriptionRepository;
  checkTrialSavedCardUseCase: CheckTrialSavedCardUseCase;
  checkTrialCardSetupUseCase: CheckTrialCardSetupUseCase;
};

async function getDeps(deps?: BillingPageDeps): Promise<BillingPageDeps> {
  if (deps) return deps;

  const { createRequestContainer } = await import('@/lib/container');
  const container = createRequestContainer();

  return {
    authGateway: container.createAuthGateway(),
    subscriptionRepository: container.createSubscriptionRepository(),
    checkTrialSavedCardUseCase: container.createCheckTrialSavedCardUseCase(),
    checkTrialCardSetupUseCase: container.createCheckTrialCardSetupUseCase(),
  };
}

export async function loadBillingData(deps?: BillingPageDeps): Promise<{
  userId: string;
  subscription: Subscription | null;
  trialCardSaved: boolean;
}> {
  const d = await getDeps(deps);
  const user = await d.authGateway.requireUser();
  const subscription = await d.subscriptionRepository.findByUserId(user.id);
  const trialCardSaved =
    subscription?.status === 'inTrial'
      ? (await d.checkTrialSavedCardUseCase.execute({ userId: user.id }))
          .cardSaved
      : false;
  return { userId: user.id, subscription, trialCardSaved };
}

type BillingPageErrorCode =
  'cancellation_failed' | 'portal_failed' | 'trial_payment_method_failed';

type BillingBanner = { tone: 'error'; message: string };

// BUG-308: the add-card flow returns here with its outcome.
async function getTrialPaymentMethodNotice(input: {
  returned: string | string[] | undefined;
  subscription: Subscription;
  trialCancellationScheduled: boolean;
  deps: BillingPageDeps | undefined;
}): Promise<string | null> {
  const { subscription } = input;
  switch (normalizeSearchParam(input.returned)) {
    case 'success': {
      const { checkTrialCardSetupUseCase } = await getDeps(input.deps);
      const setup = await checkTrialCardSetupUseCase.execute({
        userId: subscription.userId,
      });
      switch (setup.status) {
        case 'saved':
          return 'Your card is saved.';
        case 'refused':
          return REFUSED_TRIAL_CARD_NOTICES[setup.reason];
        case 'confirming':
          // BUG-364: completion after the cancellation keeps no card.
          return input.trialCancellationScheduled
            ? REFUSED_TRIAL_CARD_NOTICES.trial_cancellation_scheduled
            : 'Stripe is confirming your card. Refresh this page in a moment.';
        case 'none':
          return null;
      }
      return null;
    }
    case 'cancel':
      return subscription.status === 'inTrial'
        ? 'No card was added. Your trial continues.'
        : 'No card was added.';
    default:
      return null;
  }
}

function parseBillingErrorCode(
  error: string | string[] | undefined,
): BillingPageErrorCode | undefined {
  const value = normalizeSearchParam(error);
  if (
    value === 'cancellation_failed' ||
    value === 'portal_failed' ||
    value === 'trial_payment_method_failed'
  ) {
    return value;
  }
  return undefined;
}

function getBillingBanner(
  code: BillingPageErrorCode | undefined,
  trialCancellationScheduled: boolean,
  canReviewTrialTerms: boolean,
): BillingBanner | null {
  if (!code) return null;
  switch (code) {
    case 'cancellation_failed':
      return {
        tone: 'error',
        message:
          "We couldn't open cancellation review. Refresh Billing to check your subscription or email support for help.",
      };
    case 'portal_failed':
      return {
        tone: 'error',
        message: "Couldn't open the billing portal. Please try again.",
      };
    // DEBT-414 F03b: the add-card dialog opens this page when adding a card
    // cannot start, including when the terms changed after they were displayed,
    // which is refused before Stripe is contacted, so the message names no cause.
    case 'trial_payment_method_failed':
      // BUG-364: the add-card action refuses a trial whose cancellation is
      // scheduled, and the trial banner then offers no terms to review.
      if (trialCancellationScheduled) {
        return {
          tone: 'error',
          message:
            "We couldn't add your card because your trial's cancellation is scheduled.",
        };
      }
      return {
        tone: 'error',
        message: canReviewTrialTerms
          ? `We couldn't start adding your card. Review the current terms from the trial banner and try again. If it keeps happening, email ${SUPPORT_EMAIL}.`
          : `We couldn't start adding your card. Email ${SUPPORT_EMAIL} for help.`,
      };
  }

  return null;
}

export type BillingPageViewProps = BillingContentProps & {
  banner?: BillingBanner | null;
  notice?: string | null;
};

export function BillingPageView(props: BillingPageViewProps) {
  const { banner, notice, ...contentProps } = props;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold font-heading tracking-tight text-foreground">
          Billing
        </h1>
        <p className="mt-1 text-base text-muted-foreground">
          Manage your subscription and billing details.
        </p>
      </div>

      {banner ? <ErrorCard>{banner.message}</ErrorCard> : null}
      {notice ? (
        <Card role="status" className="gap-0 rounded-2xl p-4 text-sm shadow-sm">
          {notice}
        </Card>
      ) : null}

      <BillingContent {...contentProps} />
    </div>
  );
}

export type BillingPageProps = {
  deps?: BillingPageDeps;
  searchParams?: Promise<{
    error?: string | string[];
    trial_payment_method?: string | string[];
  }>;
};

export default async function BillingPage(props?: BillingPageProps) {
  const requestBoundary = awaitRequestBoundary();
  const searchParamsPromise = Promise.resolve(props?.searchParams);

  // Prerender stops here. Starting the user lookup earlier leaves its
  // rejection unhandled when the build skips Clerk (DEBT-545).
  await requestBoundary;

  const [{ subscription, trialCardSaved }, resolvedSearchParams] =
    await Promise.all([loadBillingData(props?.deps), searchParamsPromise]);
  const now = new Date();
  const trialCancellationScheduled =
    subscription?.status === 'inTrial' && subscription.cancelAtPeriodEnd;
  const trialCardWindowClosed =
    subscription?.status === 'inTrial' &&
    !canStillSaveTrialCard(subscription.currentPeriodEnd, now);
  const banner = getBillingBanner(
    parseBillingErrorCode(resolvedSearchParams?.error),
    trialCancellationScheduled,
    subscription?.status === 'inTrial' &&
      !trialCardSaved &&
      !trialCardWindowClosed,
  );

  if (!subscription) {
    return <BillingPageView subscription={null} banner={banner} />;
  }

  return (
    <BillingPageView
      subscription={subscription}
      manageBillingAction={manageBillingAction}
      {...(isEntitled(subscription, now) && !subscription.cancelAtPeriodEnd
        ? { cancelSubscriptionAction }
        : {})}
      trialCardSaved={trialCardSaved}
      trialCardWindowClosed={trialCardWindowClosed}
      banner={banner}
      notice={
        await getTrialPaymentMethodNotice({
          returned: resolvedSearchParams?.trial_payment_method,
          subscription,
          trialCancellationScheduled,
          deps: props?.deps,
        })
      }
    />
  );
}
