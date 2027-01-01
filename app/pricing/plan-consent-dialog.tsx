'use client';

import { useId, useRef } from 'react';
import { useFormStatus } from 'react-dom';
import type { PricingAction } from '@/app/pricing/pricing-auth-cta';
import type { PlanTrialOffer } from '@/app/pricing/types';
import { ConsentSubmitButton } from '@/components/consent-submit-button';
import { ConsentTerms } from '@/components/consent-terms';
import { ErrorCard } from '@/components/error-card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { PRICING_DATA } from '@/lib/pricing-data';
import type { PricingPlan } from '@/lib/routes';
import { TRIAL_DAYS } from '@/src/domain/value-objects/commercial-offer';

type PlanConsentDetailsProps = {
  plan: PricingPlan;
  /** The server's dated trial offer, or null to sell the paid plan. */
  trialOffer: PlanTrialOffer | null;
};

export function PlanConsentDetails({
  plan,
  trialOffer,
}: PlanConsentDetailsProps) {
  return (
    <ConsentTerms
      consent={trialOffer?.consent ?? PRICING_DATA[plan].standardConsent}
    />
  );
}

// BUG-322: why the last attempt failed. It hides while a retry is pending, so
// a retry that fails again shows, and announces, it afresh.
function CheckoutError({ id, message }: { id: string; message: string }) {
  const { pending } = useFormStatus();
  if (pending) return null;
  return (
    <div id={id}>
      <ErrorCard className="p-4">{message}</ErrorCard>
    </div>
  );
}

export function PlanConsentDialog({
  shownTo,
  plan,
  trialOffer,
  initiallyOpen = false,
  errorMessage,
  subscribeAction,
}: PlanConsentDetailsProps & {
  /**
   * The user who reads these terms. The server refuses them from anyone else,
   * such as the next person to sign in while this tab slept (BUG-411).
   */
  shownTo: string;
  initiallyOpen?: boolean;
  /**
   * BUG-322: why the last attempt failed. The dialog covers the page's
   * banner, so the reopened dialog shows it where the person retries.
   */
  errorMessage?: string | undefined;
  subscribeAction: PricingAction;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const descriptionId = useId();
  const errorId = useId();
  const pricing = PRICING_DATA[plan];
  const hasTrial = trialOffer !== null;
  const { buttonLabel } = trialOffer?.consent ?? pricing.standardConsent;
  const disclosureVersion =
    trialOffer?.disclosureVersion ?? pricing.disclosureVersion;
  return (
    <Dialog defaultOpen={initiallyOpen}>
      <DialogTrigger asChild>
        <Button className="mt-8 h-auto w-full rounded-full py-3 text-base">
          {hasTrial
            ? pricing.trialCta
            : plan === 'monthly'
              ? 'Subscribe monthly'
              : 'Subscribe annual'}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        // Focus moves to the title on open, which can cut off the error's
        // alert, so the dialog's description includes it.
        aria-describedby={
          errorMessage ? `${descriptionId} ${errorId}` : descriptionId
        }
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle
            ref={titleRef}
            tabIndex={-1}
            className="rounded-sm ring-focus"
          >
            {hasTrial
              ? `Start your ${TRIAL_DAYS}-day free trial`
              : `Subscribe to ${pricing.name}`}
          </DialogTitle>
          <DialogDescription id={descriptionId}>
            {hasTrial
              ? 'Review the terms, then start. No payment method is needed today.'
              : 'Review the terms, then subscribe.'}
          </DialogDescription>
        </DialogHeader>
        <form
          // DEBT-414 F19b: the opt-in accepts one exact text. When a refused
          // offer brings another, the form starts again, unchecked.
          key={trialOffer?.signature ?? disclosureVersion}
          action={subscribeAction}
          aria-label={`Subscribe ${plan} plan`}
          className="space-y-4"
        >
          {errorMessage ? (
            <CheckoutError id={errorId} message={errorMessage} />
          ) : null}
          <input type="hidden" name="shownTo" value={shownTo} />
          <input
            type="hidden"
            name="disclosureVersion"
            value={disclosureVersion}
          />
          <input type="hidden" name="hasTrial" value={String(hasTrial)} />
          {trialOffer ? (
            <>
              <input
                type="hidden"
                name="trialEndsAt"
                value={trialOffer.trialEndsAt}
              />
              <input
                type="hidden"
                name="trialOfferSignature"
                value={trialOffer.signature}
              />
            </>
          ) : null}
          <PlanConsentDetails plan={plan} trialOffer={trialOffer} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <ConsentSubmitButton label={buttonLabel} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
