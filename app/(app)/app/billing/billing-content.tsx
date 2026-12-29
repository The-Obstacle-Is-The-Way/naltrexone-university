import { IdempotencyKeyField } from '@/components/idempotency-key-field';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PRICING_DATA } from '@/lib/pricing-data';
import { TRIAL_CARD_WINDOW_CLOSED } from '@/lib/refused-trial-card-notices';
import { SUPPORT_EMAIL } from '@/lib/support';
import { formatRenewalNoticeCutoff } from '@/src/application/shared/renewal-notice-email-format';
import type { Subscription } from '@/src/domain/entities';
import { classifyTrialEnding, type TrialEnding } from '@/src/domain/services';
import type { SubscriptionStatus } from '@/src/domain/value-objects';
import { ManageBillingButton } from './billing-client';

// BUG-308: learner-facing names for the domain's subscription statuses.
const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  paymentProcessing: 'Payment processing',
  paymentFailed: 'Payment failed',
  inTrial: 'Free trial',
  active: 'Active',
  canceled: 'Canceled',
  unpaid: 'Unpaid',
  paused: 'Paused',
  pastDue: 'Payment past due',
};

/** Extracted for testing (Server Components can't be directly tested) */
export type BillingContentProps =
  | {
      subscription: Subscription;
      manageBillingAction: (formData: FormData) => Promise<void>;
      cancelSubscriptionAction?: (formData: FormData) => Promise<void>;
      trialCardSaved?: boolean;
      trialCardWindowClosed?: boolean;
    }
  | {
      subscription: null;
      manageBillingAction?: never;
      cancelSubscriptionAction?: never;
      trialCardSaved?: never;
    };

function trialRenewalCopy(
  subscription: Subscription,
  ending: TrialEnding,
  cardSaved: boolean,
): string {
  const pricing = PRICING_DATA[subscription.plan];
  switch (ending) {
    // BUG-364: the trial ends as scheduled; while it lasts it still blocks
    // Checkout, so the way back is undoing the cancellation or support.
    // Without a card, undoing it alone still ends the trial.
    case 'cancellationScheduled':
      return cardSaved
        ? `Your trial ends without a charge. To keep access after it, undo the cancellation in Stripe, or email ${SUPPORT_EMAIL}.`
        : `Your trial ends without a charge. To keep access after it, undo the cancellation in Stripe and then add a card, or email ${SUPPORT_EMAIL}.`;
    case 'renewsOnSavedCard':
      return `Renews at ${pricing.price} per ${pricing.frequency} on your saved card when your trial ends, until you cancel.`;
    case 'needsCard':
      return 'No card on file. Your trial ends without a charge unless you add a card from the trial banner.';
  }
}

function TrialRenewalLine({
  subscription,
  cardSaved,
  windowClosed,
}: {
  subscription: Subscription;
  cardSaved: boolean;
  windowClosed: boolean;
}) {
  const ending = classifyTrialEnding({
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    cardSaved,
  });
  return (
    <div className="text-sm text-muted-foreground">
      {windowClosed && !cardSaved
        ? TRIAL_CARD_WINDOW_CLOSED
        : trialRenewalCopy(subscription, ending, cardSaved)}
    </div>
  );
}

export function BillingContent(props: BillingContentProps) {
  const subscription = props.subscription;

  return (
    <Card className="gap-0 rounded-2xl p-6 shadow-sm">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="text-sm font-medium text-foreground">
            Subscription
          </div>
          {subscription ? (
            <>
              <div className="text-sm text-muted-foreground">
                {PRICING_DATA[subscription.plan].name} ·{' '}
                {SUBSCRIPTION_STATUS_LABELS[subscription.status]}
              </div>
              {subscription.status === 'inTrial' ? (
                <TrialRenewalLine
                  subscription={subscription}
                  cardSaved={props.trialCardSaved ?? false}
                  windowClosed={props.trialCardWindowClosed ?? false}
                />
              ) : null}
            </>
          ) : (
            <div className="text-sm text-muted-foreground">
              No subscription found.
            </div>
          )}
        </div>

        {subscription ? (
          <div className="flex flex-col gap-3 sm:flex-row lg:shrink-0">
            <form action={props.manageBillingAction}>
              <IdempotencyKeyField />
              <ManageBillingButton />
            </form>
            {props.cancelSubscriptionAction ? (
              <form action={props.cancelSubscriptionAction}>
                <ManageBillingButton intent="cancel" />
              </form>
            ) : null}
          </div>
        ) : null}
      </div>

      {subscription?.cancelAtPeriodEnd ? (
        <div className="mt-4 rounded-xl border border-warning bg-warning/15 p-4 text-sm text-warning-foreground">
          <div className="font-medium">Cancellation scheduled</div>
          <div className="mt-1">
            Your subscription will cancel on{' '}
            <span className="font-medium">
              {formatRenewalNoticeCutoff(subscription.currentPeriodEnd)}
            </span>
            . You&apos;ll keep access until then.
          </div>
        </div>
      ) : null}
      <p className="mt-4 border-t border-border pt-4 text-sm text-muted-foreground">
        {props.cancelSubscriptionAction
          ? 'Review and confirm cancellation in Stripe. You can also cancel by emailing '
          : 'For billing help, email '}
        <Button
          asChild
          variant="link"
          className="h-auto max-w-full whitespace-normal break-all p-0 underline underline-offset-4"
        >
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
        </Button>
        {props.cancelSubscriptionAction
          ? ' from the email address on your account.'
          : '.'}
      </p>
    </Card>
  );
}
