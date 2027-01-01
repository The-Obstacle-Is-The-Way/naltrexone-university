import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { TrialPaymentConsentDialog } from '@/app/(app)/app/trial-payment-consent-dialog';
import { createTrialPaymentMethodAction } from '@/app/(app)/app/trial-payment-method-actions';
import { AppDesktopNav } from '@/components/app-desktop-nav';
import { AuthNav } from '@/components/auth-nav';
import { MobileNav } from '@/components/mobile-nav';
import { getRequestAuthState } from '@/lib/auth-request-cache';
import { createDepsResolver, loadAppContainer } from '@/lib/controller-helpers';
import {
  createTrialPaymentConsent,
  PRICING_DATA,
  TRIAL_PAYMENT_DISCLOSURE_VERSION,
} from '@/lib/pricing-data';
import { TRIAL_CARD_WINDOW_CLOSED } from '@/lib/refused-trial-card-notices';
import { ROUTES } from '@/lib/routes';
import { ApplicationError } from '@/src/application/errors';
import type { AuthGateway } from '@/src/application/ports/gateways';
import type {
  CheckEntitlementUseCase,
  CheckTrialSavedCardUseCase,
} from '@/src/application/ports/use-cases';
import { formatRenewalNoticeCutoff } from '@/src/application/shared/renewal-notice-email-format';
import {
  canStillSaveTrialCard,
  classifyTrialEnding,
  type TrialEnding,
} from '@/src/domain/services';
import type {
  SubscriptionPlan,
  SubscriptionStatus,
} from '@/src/domain/value-objects';
import { awaitRequestBoundary } from './request-boundary';

// Shared layout executes auth/entitlement checks on every app route request.
// Explicitly cap server-rendered work to avoid Vercel Fluid Compute defaults.
export const maxDuration = 30;

export type AppLayoutDeps = {
  authGateway: AuthGateway;
  checkEntitlementUseCase: CheckEntitlementUseCase;
  checkTrialSavedCardUseCase: CheckTrialSavedCardUseCase;
};

export type EntitledAppUser = {
  userId: string;
  subscriptionStatus: SubscriptionStatus | null;
  plan: SubscriptionPlan | null;
  trialEndsAt: Date | null;
  // BUG-308 and BUG-364: whether the trial renews on a saved card, needs one,
  // or ends because a cancellation is scheduled; null outside a trial.
  trialEnding: TrialEnding | null;
};

const getCheckTrialSavedCardUseCase = createDepsResolver<
  CheckTrialSavedCardUseCase,
  { createCheckTrialSavedCardUseCase: () => CheckTrialSavedCardUseCase }
>(
  (container) => container.createCheckTrialSavedCardUseCase(),
  loadAppContainer,
);

export async function enforceEntitledAppUser(
  deps?: AppLayoutDeps,
  redirectFn: (url: string) => never = redirect,
): Promise<EntitledAppUser> {
  const authState = await getRequestAuthState({ deps });

  if (!authState.user) {
    throw new ApplicationError('UNAUTHENTICATED', 'User not authenticated');
  }

  if (!authState.entitlement.isEntitled) {
    const reason = authState.entitlement.reason ?? 'subscription_required';
    redirectFn(`${ROUTES.PRICING}?reason=${reason}`);
  }

  const subscriptionStatus = authState.entitlement.subscriptionStatus ?? null;
  // Only a trial can be waiting for a card, so only a trial pays for the query.
  const trialEnding =
    subscriptionStatus === 'inTrial'
      ? classifyTrialEnding({
          cancelAtPeriodEnd: authState.entitlement.cancelAtPeriodEnd ?? false,
          cardSaved: (
            await (
              await getCheckTrialSavedCardUseCase(
                deps?.checkTrialSavedCardUseCase,
              )
            ).execute({ userId: authState.user.id })
          ).cardSaved,
        })
      : null;

  return {
    userId: authState.user.id,
    subscriptionStatus,
    plan: authState.entitlement.plan ?? null,
    trialEndsAt: authState.entitlement.trialEndsAt ?? null,
    trialEnding,
  };
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Full days remaining before the trial ends. A trial runs a little over eight
 * days (DEBT-414 F19b), so rounding up would show a day the learner does not
 * have. Never negative: render-time `now` can drift past `trialEndsAt` after
 * the entitlement check.
 */
export function getTrialDaysLeft(trialEndsAt: Date, now: Date): number {
  return Math.max(
    0,
    Math.floor((trialEndsAt.getTime() - now.getTime()) / MS_PER_DAY),
  );
}

function formatTrialCountdown(daysLeft: number): string {
  if (daysLeft === 0) return 'Less than 1 day left in trial';
  return `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left in trial`;
}

export type AppLayoutShellProps = {
  children: React.ReactNode;
  mobileNav: React.ReactNode;
  authNav: React.ReactNode;
  banner?: React.ReactNode;
};

export function AppLayoutShell({
  children,
  mobileNav,
  authNav,
  banner,
}: AppLayoutShellProps) {
  return (
    <div className="flex h-dvh min-h-screen flex-col bg-background">
      {banner}
      <header className="relative border-b border-border bg-background">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              href={ROUTES.APP_DASHBOARD}
              className="rounded-md text-base font-bold font-heading whitespace-nowrap text-foreground transition-colors hover:text-foreground/80 ring-focus"
            >
              Addiction Boards
            </Link>
            <AppDesktopNav />
          </div>
          <div className="flex items-center gap-2">
            {mobileNav}
            {/* DEBT-421: ThemeToggle unmounted while light mode is disabled. */}
            {authNav}
          </div>
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col px-4 py-8 sm:px-6 lg:px-8"
      >
        <Suspense
          fallback={
            <output
              className="text-sm text-muted-foreground"
              aria-live="polite"
            >
              Loading app content…
            </output>
          }
        >
          {children}
        </Suspense>
      </main>
    </div>
  );
}

// Pattern Registry F-10: layout-level informational banner (DEBT-410).
function ManageBillingLink() {
  return (
    <Link
      href={ROUTES.APP_BILLING}
      className="underline font-medium transition-colors hover:text-foreground"
    >
      Manage billing
    </Link>
  );
}

export function TrialCountdownBanner({
  userId,
  now,
  plan,
  trialEndsAt,
  ending,
  createTrialPaymentMethodActionFn,
}: {
  userId: string;
  now: Date;
  plan: SubscriptionPlan;
  trialEndsAt: Date;
  ending: TrialEnding;
  createTrialPaymentMethodActionFn: (formData: FormData) => Promise<void>;
}) {
  const pricing = PRICING_DATA[plan];
  return (
    // Server-rendered at page load; no live-region role needed.
    <div className="block border-b border-border bg-card px-4 py-3 text-sm text-muted-foreground">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-3">
        <span className="font-medium text-foreground">
          {formatTrialCountdown(getTrialDaysLeft(trialEndsAt, now))}
        </span>
        {ending === 'cancellationScheduled' ? (
          <>
            {/* BUG-364: the trial ends as scheduled, so no card is offered. */}
            <span className="text-foreground">
              {`Cancellation scheduled. Your access ends ${formatRenewalNoticeCutoff(trialEndsAt)}.`}
            </span>
            <ManageBillingLink />
          </>
        ) : ending === 'renewsOnSavedCard' ? (
          <>
            {/* BUG-308: the trial already renews on the learner's card. */}
            <span className="text-foreground">
              {`${pricing.name} renews at ${pricing.price} per ${pricing.frequency} on your saved card when your trial ends.`}
            </span>
            <ManageBillingLink />
          </>
        ) : !canStillSaveTrialCard(trialEndsAt, now) ? (
          <span className="text-foreground">{TRIAL_CARD_WINDOW_CLOSED}</span>
        ) : (
          <>
            <span className="text-foreground">
              Add a card before your trial ends to keep access.
            </span>
            {/* DEBT-414 F03b: the add-card terms and opt-in live in this dialog. */}
            <TrialPaymentConsentDialog
              shownTo={userId}
              terms={{
                plan,
                consent: createTrialPaymentConsent(plan, trialEndsAt),
                disclosureVersion: TRIAL_PAYMENT_DISCLOSURE_VERSION,
                trialEndsAt: trialEndsAt.toISOString(),
              }}
              createTrialPaymentMethodActionFn={
                createTrialPaymentMethodActionFn
              }
            />
          </>
        )}
      </div>
    </div>
  );
}

export function PastDueBanner() {
  return (
    // Server-rendered at page load; no live-region role needed.
    <div className="block border-b border-warning bg-warning/10 px-4 py-3 text-center text-sm text-warning-foreground">
      Your payment failed — please{' '}
      <Link
        href={ROUTES.APP_BILLING}
        className="underline font-medium transition-colors hover:text-foreground"
      >
        update your billing information
      </Link>
      .
    </div>
  );
}

export async function renderAppLayout(input: {
  children: React.ReactNode;
  enforceEntitledAppUserFn?: () => Promise<EntitledAppUser>;
  authNavFn?: () => Promise<React.ReactNode>;
  mobileNav?: React.ReactNode;
  createTrialPaymentMethodActionFn?: (formData: FormData) => Promise<void>;
  nowFn?: () => Date;
}): Promise<React.ReactElement> {
  const enforceEntitledAppUserFn =
    input.enforceEntitledAppUserFn ?? enforceEntitledAppUser;
  const authNavFn =
    input.authNavFn ?? (() => AuthNav({ showPrimaryLink: false }));
  const mobileNav = input.mobileNav ?? <MobileNav />;
  const createTrialPaymentMethodActionFn =
    input.createTrialPaymentMethodActionFn ?? createTrialPaymentMethodAction;
  const nowFn = input.nowFn ?? (() => new Date());

  const [
    { userId, subscriptionStatus, plan, trialEndsAt, trialEnding },
    authNav,
  ] = await Promise.all([enforceEntitledAppUserFn(), authNavFn()]);
  const banner =
    subscriptionStatus === 'pastDue' ? (
      <PastDueBanner />
    ) : subscriptionStatus === 'inTrial' &&
      plan &&
      trialEndsAt &&
      trialEnding ? (
      <TrialCountdownBanner
        userId={userId}
        now={nowFn()}
        plan={plan}
        trialEndsAt={trialEndsAt}
        ending={trialEnding}
        createTrialPaymentMethodActionFn={createTrialPaymentMethodActionFn}
      />
    ) : undefined;

  // Next.js keeps the pages a learner left, with what they entered, through a
  // sign-out. The key drops them when someone else signs in from the same tab.
  return (
    <AppLayoutShell
      key={userId}
      authNav={authNav}
      mobileNav={mobileNav}
      banner={banner}
    >
      {input.children}
    </AppLayoutShell>
  );
}

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await awaitRequestBoundary();
  return renderAppLayout({ children });
}
