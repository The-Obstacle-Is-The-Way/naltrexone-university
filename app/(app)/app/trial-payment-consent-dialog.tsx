'use client';

import { useRef } from 'react';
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
import type { CheckoutConsent } from '@/lib/pricing-data';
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
  createTrialPaymentMethodActionFn: (formData: FormData) => Promise<void>;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const { plan, consent, disclosureVersion, trialEndsAt } = terms;
  return (
    <Dialog>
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
          action={createTrialPaymentMethodActionFn}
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
