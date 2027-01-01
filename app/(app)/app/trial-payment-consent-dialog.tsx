'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { TrialPaymentMethodOutcome } from '@/app/(app)/app/trial-payment-method-action-handler';
import { ConsentSubmitButton } from '@/components/consent-submit-button';
import { ConsentTerms } from '@/components/consent-terms';
import { IdempotencyKeyField } from '@/components/idempotency-key-field';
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
import { useNotification } from '@/components/ui/notification-provider';
import type { CheckoutConsent } from '@/lib/pricing-data';
import { TRIAL_CARD_REFUSED_ROUTE } from '@/lib/routes';
import type { SubscriptionPlan } from '@/src/domain/value-objects';

/**
 * The add-card terms as the server built them (DEBT-414 F19b): they name the
 * trial's exact end, so the browser shows these strings and formats no date.
 */
export type TrialPaymentTerms = {
  plan: SubscriptionPlan;
  consent: CheckoutConsent;
  disclosureVersion: string;
  /** ISO 8601: the end the terms name. */
  trialEndsAt: string;
};

// DEBT-414 F03b: the trial add-card offer, in the same S-4 consent dialog as
// checkout: bold terms, a separate unchecked renewal opt-in, and the displayed
// version and trial end, which the server compares with the current ones
// before Stripe. They need no signature, unlike a new trial's offer: the
// trial already exists, so its end is on record to compare with.
export function TrialPaymentConsentDialog({
  shownTo,
  terms,
  createTrialPaymentMethodActionFn,
}: {
  /** The user who reads these terms, as in the checkout dialog (BUG-411). */
  shownTo: string;
  terms: TrialPaymentTerms;
  createTrialPaymentMethodActionFn: (
    formData: FormData,
  ) => Promise<TrialPaymentMethodOutcome>;
}) {
  const router = useRouter();
  const { notify } = useNotification();
  const [isOpen, setIsOpen] = useState(false);
  // Which opening of the dialog is on screen, or null while it is closed.
  const openingRef = useRef<symbol | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const { plan, consent, disclosureVersion, trialEndsAt } = terms;

  // The move to Billing is made here and not by a redirect from the action.
  // Next answers a form's redirect by building everything around the form
  // again. This form is in the layout around every signed-in page, so the
  // pages the learner left would lose what was not saved there.
  async function addCard(formData: FormData): Promise<void> {
    const opening = openingRef.current;
    const outcome = await createTrialPaymentMethodActionFn(formData);
    if (!outcome?.refused) return;
    if (openingRef.current === opening) {
      setDialogOpen(false);
      router.push(TRIAL_CARD_REFUSED_ROUTE);
    } else if (openingRef.current === null) {
      // Someone who closed the dialog meanwhile stays where they are.
      notify({ message: "We couldn't start adding your card.", tone: 'error' });
    }
    // The banner is in the layout, which an open page would keep as it was,
    // with the terms just refused, perhaps another person's (BUG-411). Ask
    // after the move: a refresh from the action raced it on a page from an
    // older release, and the message in Billing could be lost.
    router.refresh();
  }

  function setDialogOpen(open: boolean): void {
    openingRef.current = open ? Symbol('opening') : null;
    setIsOpen(open);
  }

  return (
    <Dialog open={isOpen} onOpenChange={setDialogOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="rounded-full"
        >
          Add a card to keep access
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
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
            Keep access after your trial
          </DialogTitle>
          <DialogDescription>
            Review the terms, then add a card on Stripe's secure page.
          </DialogDescription>
        </DialogHeader>
        <form
          // An opt-in accepts one exact text: other terms start unchecked.
          key={`${plan}:${disclosureVersion}:${trialEndsAt}`}
          action={addCard}
          aria-label="Add a card"
          className="space-y-4"
        >
          <IdempotencyKeyField />
          <input type="hidden" name="shownTo" value={shownTo} />
          <input type="hidden" name="plan" value={plan} />
          <input
            type="hidden"
            name="disclosureVersion"
            value={disclosureVersion}
          />
          <input type="hidden" name="trialEndsAt" value={trialEndsAt} />
          <ConsentTerms consent={consent} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <ConsentSubmitButton label={consent.buttonLabel} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
