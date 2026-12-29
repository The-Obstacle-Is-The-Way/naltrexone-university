import type { Metadata } from 'next';
import { type ReactNode, Suspense } from 'react';
import { manageBillingAction } from '@/app/pricing/manage-billing-actions';
import { PricingView } from '@/app/pricing/pricing-view';
import { PricingViewSkeleton } from '@/app/pricing/pricing-view-skeleton';
import {
  subscribeAnnualAction,
  subscribeMonthlyAction,
} from '@/app/pricing/subscribe-actions';
import {
  quotePlanTrialOffers,
  type TrialOfferQuote,
} from '@/app/pricing/trial-offers';
import type { PlanTrialOffers, PricingBanner } from '@/app/pricing/types';
import { MarketingLayout } from '@/components/marketing/marketing-layout';
import { getRequestAuthState } from '@/lib/auth-request-cache';
import { createDepsResolver, loadAppContainer } from '@/lib/controller-helpers';
import { publicPageMetadata } from '@/lib/public-page-metadata';
import { lateTrialCardNotice } from '@/lib/refused-trial-card-notices';
import {
  type PricingBillingRecoveryReason,
  type PricingPlan,
  ROUTES,
} from '@/lib/routes';
import { normalizeSearchParam } from '@/lib/search-params';
import { SUPPORT_EMAIL } from '@/lib/support';
import type { AuthGateway } from '@/src/application/ports/gateways';
import type { TrialPaymentMethodSetupTerminalReason } from '@/src/application/ports/repositories';
import type {
  CheckEntitlementUseCase,
  CheckTrialCardSetupUseCase,
} from '@/src/application/ports/use-cases';
import type { NonEntitledReason } from '@/src/application/use-cases/check-entitlement';
import type { SubscriptionStatus } from '@/src/domain/value-objects';

export const metadata: Metadata = publicPageMetadata({
  title: 'Pricing - Addiction Boards',
  description:
    'Compare monthly and annual Addiction Boards plans and learn how the free trial works before choosing your board-prep subscription.',
  path: ROUTES.PRICING,
});

export const maxDuration = 30;

export type { PricingViewProps } from '@/app/pricing/pricing-view';
export { runSubscribeAction } from '@/app/pricing/subscribe-action';
// Re-export for tests
export type { PricingBanner } from '@/app/pricing/types';
export { PricingView };

export type PricingPageDeps = {
  authGateway: AuthGateway;
  checkEntitlementUseCase: CheckEntitlementUseCase;
  quoteTrialOfferUseCase: TrialOfferQuote;
  checkTrialCardSetupUseCase: CheckTrialCardSetupUseCase;
};

export type PricingData = {
  isAuthenticated: boolean;
  isEntitled: boolean;
  reason: NonEntitledReason | null;
  /** null means no subscription record exists (trial-eligible per DEBT-410 D9). */
  subscriptionStatus: SubscriptionStatus | null;
  /**
   * DEBT-414 F19b: what a signed-in, trial-eligible learner can accept; null
   * for everyone else. A signed-out visitor signs up before seeing terms.
   */
  trialOffers: PlanTrialOffers | null;
  /**
   * DEBT-414 F19b: why the last card of a learner without access was refused,
   * if it was. The app no longer opens for them, so its Billing page cannot
   * say so.
   */
  refusedTrialCard: TrialPaymentMethodSetupTerminalReason | null;
};

const getTrialOfferQuote = createDepsResolver<
  TrialOfferQuote,
  { createQuoteTrialOfferUseCase: () => TrialOfferQuote }
>((container) => container.createQuoteTrialOfferUseCase(), loadAppContainer);

const getTrialCardCheck = createDepsResolver<
  CheckTrialCardSetupUseCase,
  { createCheckTrialCardSetupUseCase: () => CheckTrialCardSetupUseCase }
>(
  (container) => container.createCheckTrialCardSetupUseCase(),
  loadAppContainer,
);

async function readRefusedTrialCard(
  userId: string,
  deps: PricingPageDeps | undefined,
): Promise<TrialPaymentMethodSetupTerminalReason | null> {
  const check = await getTrialCardCheck(deps?.checkTrialCardSetupUseCase);
  const setup = await check.execute({ userId });
  return setup.status === 'refused' ? setup.reason : null;
}

function isTrialEligible(input: {
  isEntitled: boolean;
  subscriptionStatus: SubscriptionStatus | null;
}): boolean {
  return !input.isEntitled && input.subscriptionStatus === null;
}

export async function loadPricingData(
  deps?: PricingPageDeps | undefined,
): Promise<PricingData> {
  const authState = await getRequestAuthState({ deps });
  if (!authState.user) {
    return {
      isAuthenticated: false,
      // Anonymous pricing visits should not show a banner (DEBT-410 PR-1).
      isEntitled: false,
      reason: null,
      subscriptionStatus: null,
      trialOffers: null,
      refusedTrialCard: null,
    };
  }

  const { isEntitled } = authState.entitlement;
  const subscriptionStatus = authState.entitlement.subscriptionStatus ?? null;
  return {
    isAuthenticated: true,
    isEntitled,
    reason: authState.entitlement.reason ?? null,
    subscriptionStatus,
    trialOffers: isTrialEligible({ isEntitled, subscriptionStatus })
      ? quotePlanTrialOffers(
          await getTrialOfferQuote(deps?.quoteTrialOfferUseCase),
          authState.user.id,
        )
      : null,
    refusedTrialCard:
      !isEntitled && subscriptionStatus !== null
        ? await readRefusedTrialCard(authState.user.id, deps)
        : null,
  };
}

type PricingSearchParams = {
  checkout?: string | string[] | undefined;
  portal?: string | string[] | undefined;
  reason?: string | string[] | undefined;
  plan?: string | string[] | undefined;
};

export type PricingTrialContext = {
  subscriptionStatus: SubscriptionStatus | null;
  refusedTrialCard?: TrialPaymentMethodSetupTerminalReason | null;
};

export function getPricingBanner(
  searchParams: PricingSearchParams,
  trialContext?: PricingTrialContext,
): PricingBanner | null {
  const checkout = normalizeSearchParam(searchParams.checkout);
  const portal = normalizeSearchParam(searchParams.portal);
  const reason = normalizeSearchParam(searchParams.reason);

  if (checkout === 'rate_limited') {
    return {
      tone: 'info',
      message: 'Too many checkout attempts. Please wait and try again.',
    };
  }

  if (checkout === 'error') {
    return {
      tone: 'error',
      message: 'Checkout failed. Please try again.',
    };
  }

  // DEBT-414 F19b: the server refused before it created anything.
  if (checkout === 'offer_changed') {
    return {
      tone: 'info',
      message:
        'This offer was updated after you opened the page, so nothing was started. Review the current terms, then try again.',
    };
  }

  if (checkout === 'cancel') {
    return {
      tone: 'info',
      message: 'Checkout canceled.',
    };
  }

  if (portal === 'error') {
    return {
      tone: 'error',
      message: "Couldn't open the billing portal. Please try again.",
    };
  }

  if (reason === 'subscription_required') {
    // No subscription record at all = trial-eligible (DEBT-410 D9).
    if (trialContext && trialContext.subscriptionStatus === null) {
      return {
        tone: 'info',
        message: 'Start your free trial to access the app — no card required.',
      };
    }
    const lateCardNotice = lateTrialCardNotice(trialContext?.refusedTrialCard);
    if (lateCardNotice) {
      return {
        tone: 'info',
        message: `${lateCardNotice} Choose a plan to continue.`,
      };
    }
    // A lapsed trial cancels with its period already over, so it arrives
    // here (not as subscription_canceled). Because prior paid cancellations
    // have the same persisted shape, keep this copy trial-neutral.
    if (trialContext?.subscriptionStatus === 'canceled') {
      return {
        tone: 'info',
        message: 'Your access ended — choose a plan to continue.',
      };
    }
    return {
      tone: 'info',
      message: 'Subscription required to access the app.',
    };
  }

  if (reason === 'manage_billing') {
    return {
      tone: 'info',
      message: 'Subscription found. Manage billing to resolve payment issues.',
    };
  }

  if (reason === 'subscription_canceled') {
    return {
      tone: 'info',
      message:
        'Your subscription is inactive. Choose a plan to restart access.',
    };
  }

  if (reason === 'payment_processing') {
    return {
      tone: 'info',
      message:
        'Payment processing. It may take a moment for access to activate.',
    };
  }

  return null;
}

function normalizePricingPlanParam(
  plan: PricingSearchParams['plan'],
): PricingPlan | null {
  const value = normalizeSearchParam(plan);
  return value === 'monthly' || value === 'annual' ? value : null;
}

function normalizeBillingRecoveryReason(
  reason: string | undefined,
): PricingBillingRecoveryReason | null {
  return reason === 'manage_billing' || reason === 'payment_processing'
    ? reason
    : null;
}

// BUG-321: the checkout was refused because Stripe holds a subscription the
// database still lacks. It states only what happened, since a stale URL can
// show it too. With no local row the portal opens in its trial profile, which
// lets a person view or cancel but not update a card.
const STRIPE_HOLDS_UNRECORDED_SUBSCRIPTION_BANNER: PricingBanner = {
  tone: 'info',
  message: `Stripe reported an existing subscription on your account when you tried to check out. View or cancel it in the billing portal, or contact ${SUPPORT_EMAIL}.`,
};

// Shared by both render paths so banner/CTA decisions cannot drift apart.
export function buildPricingPresentation(
  pricingData: PricingData,
  resolvedSearchParams: PricingSearchParams,
): {
  banner: PricingBanner | null;
  /** BUG-322: only a refused checkout's message reaches the plan's dialog. */
  dialogErrorMessage: string | undefined;
  manageBillingReason: PricingBillingRecoveryReason | null;
  offerManageBillingInBanner: boolean;
  selectedPlan: PricingPlan | null;
  showTrialCtas: boolean;
} {
  const reason = normalizeSearchParam(resolvedSearchParams.reason);
  const selectedPlan = normalizePricingPlanParam(resolvedSearchParams.plan);
  const checkout = normalizeSearchParam(resolvedSearchParams.checkout);
  const effectiveReason = pricingData.isAuthenticated
    ? (pricingData.reason ?? undefined)
    : (reason ?? undefined);
  const manageBillingReason = normalizeBillingRecoveryReason(effectiveReason);
  const banner = getPricingBanner(
    {
      ...resolvedSearchParams,
      reason: effectiveReason,
    },
    {
      subscriptionStatus: pricingData.subscriptionStatus,
      refusedTrialCard: pricingData.refusedTrialCard,
    },
  );

  // The database decides what the page offers; a stale copy of this
  // parameter can only add the notice, never change the offer (BUG-275).
  const stripeHoldsUnrecordedSubscription =
    pricingData.isAuthenticated &&
    !pricingData.isEntitled &&
    manageBillingReason === null &&
    checkout === 'already_subscribed';

  return {
    banner: stripeHoldsUnrecordedSubscription
      ? STRIPE_HOLDS_UNRECORDED_SUBSCRIPTION_BANNER
      : banner,
    dialogErrorMessage:
      checkout === 'error' || checkout === 'offer_changed'
        ? banner?.message
        : undefined,
    manageBillingReason,
    offerManageBillingInBanner: stripeHoldsUnrecordedSubscription,
    selectedPlan,
    showTrialCtas: isTrialEligible(pricingData),
  };
}

export async function DeferredPricingView({
  searchParams,
  deps,
}: {
  searchParams: Promise<PricingSearchParams>;
  deps?: PricingPageDeps | undefined;
}) {
  const [pricingData, resolvedSearchParams] = await Promise.all([
    loadPricingData(deps),
    searchParams,
  ]);
  const {
    banner,
    dialogErrorMessage,
    manageBillingReason,
    offerManageBillingInBanner,
    selectedPlan,
    showTrialCtas,
  } = buildPricingPresentation(pricingData, resolvedSearchParams);

  return (
    <PricingView
      isAuthenticated={pricingData.isAuthenticated}
      isEntitled={pricingData.isEntitled}
      banner={banner}
      dialogErrorMessage={dialogErrorMessage}
      selectedPlan={selectedPlan}
      showTrialCtas={showTrialCtas}
      trialOffers={pricingData.trialOffers}
      {...(manageBillingReason
        ? { manageBillingAction, manageBillingReason }
        : {})}
      {...(offerManageBillingInBanner
        ? { bannerManageBillingAction: manageBillingAction }
        : {})}
      subscribeMonthlyAction={subscribeMonthlyAction}
      subscribeAnnualAction={subscribeAnnualAction}
    />
  );
}

async function renderInjectedPricingPage(input: {
  searchParams: Promise<PricingSearchParams>;
  deps?: PricingPageDeps | undefined;
  authNavFn?: (() => ReactNode | Promise<ReactNode>) | undefined;
}) {
  const resolvedAuthNavFn =
    input.authNavFn ??
    (async () => {
      const { MarketingAuthNavFallback } = await import(
        '@/components/marketing/marketing-layout'
      );
      return <MarketingAuthNavFallback />;
    });
  const [pricingData, resolvedSearchParams, authNavSlot] = await Promise.all([
    loadPricingData(input.deps),
    input.searchParams,
    resolvedAuthNavFn(),
  ]);
  const {
    banner,
    dialogErrorMessage,
    manageBillingReason,
    offerManageBillingInBanner,
    selectedPlan,
    showTrialCtas,
  } = buildPricingPresentation(pricingData, resolvedSearchParams);

  return MarketingLayout({
    authNavSlot,
    featuresHref: `${ROUTES.HOME}#features`,
    children: (
      <PricingView
        isAuthenticated={pricingData.isAuthenticated}
        isEntitled={pricingData.isEntitled}
        banner={banner}
        dialogErrorMessage={dialogErrorMessage}
        selectedPlan={selectedPlan}
        showTrialCtas={showTrialCtas}
        trialOffers={pricingData.trialOffers}
        {...(manageBillingReason
          ? { manageBillingAction, manageBillingReason }
          : {})}
        {...(offerManageBillingInBanner
          ? { bannerManageBillingAction: manageBillingAction }
          : {})}
        subscribeMonthlyAction={subscribeMonthlyAction}
        subscribeAnnualAction={subscribeAnnualAction}
      />
    ),
  });
}

export default async function PricingPage({
  searchParams,
  deps,
  authNavFn,
}: {
  searchParams: Promise<PricingSearchParams>;
  deps?: PricingPageDeps | undefined;
  authNavFn?: (() => ReactNode | Promise<ReactNode>) | undefined;
}) {
  if (deps || authNavFn) {
    return renderInjectedPricingPage({
      searchParams,
      deps,
      authNavFn,
    });
  }

  const pricingFallback = await PricingViewSkeleton();

  return MarketingLayout({
    featuresHref: `${ROUTES.HOME}#features`,
    children: (
      <Suspense fallback={pricingFallback}>
        <DeferredPricingView searchParams={searchParams} />
      </Suspense>
    ),
  });
}
