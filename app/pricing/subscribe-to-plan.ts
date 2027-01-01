// The subscribe actions' logic, outside the 'use server' module so a client
// cannot reach its test seams: an exported server action takes only its form
// data, because a client can call one with any arguments.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { runSubscribeAction } from '@/app/pricing/subscribe-action';
import { logger } from '@/lib/logger';
import {
  incompleteForm,
  type ReportRefusal,
  reportRefusedRequest,
} from '@/lib/report-refused-request';
import { toPricingRoute } from '@/lib/routes';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { createCheckoutSession } from '@/src/adapters/controllers/billing-controller';
import type { RequestOf } from '@/src/adapters/controllers/create-action';

type CreateCheckoutSessionFn = (
  input: RequestOf<typeof createCheckoutSession>,
) => Promise<ActionResult<{ url: string }>>;

export type SubscribeActionsDeps = {
  createCheckoutSessionFn: CreateCheckoutSessionFn;
  redirectFn: (url: string) => never;
  reportRefusal: ReportRefusal;
  logError?: (context: Record<string, unknown>, msg: string) => void;
  logWarn?: (context: Record<string, unknown>, msg: string) => void;
};

type ResolvedSubscribeActionsDeps = Omit<
  SubscribeActionsDeps,
  'logError' | 'logWarn'
> & {
  logError: NonNullable<SubscribeActionsDeps['logError']>;
  logWarn: NonNullable<SubscribeActionsDeps['logWarn']>;
};

async function getDeps(
  deps?: Partial<SubscribeActionsDeps>,
): Promise<ResolvedSubscribeActionsDeps> {
  const createCheckoutSessionFn: CreateCheckoutSessionFn =
    deps?.createCheckoutSessionFn ?? ((input) => createCheckoutSession(input));

  return {
    createCheckoutSessionFn,
    redirectFn: deps?.redirectFn ?? redirect,
    reportRefusal: deps?.reportRefusal ?? reportRefusedRequest,
    logError:
      deps?.logError ??
      ((context: Record<string, unknown>, msg: string) =>
        logger.error(context, msg)),
    logWarn:
      deps?.logWarn ??
      ((context: Record<string, unknown>, msg: string) =>
        logger.warn(context, msg)),
  };
}

const SubscribeFormSchema = z.object({
  disclosureVersion: z.string().min(1),
  hasTrial: z.enum(['true', 'false']),
  // DEBT-414 F03: the separate renewal opt-in, required here as well as by
  // the browser.
  renewalOptIn: z.literal('yes'),
});

// DEBT-414 F19b: the displayed trial end and the server's signature of it.
// Without both, the use case refuses a trial as a changed offer.
function readTrialOffer(formData: FormData) {
  const trialEndsAt = formData.get('trialEndsAt');
  const signature = formData.get('trialOfferSignature');
  if (typeof trialEndsAt !== 'string' || typeof signature !== 'string') {
    return null;
  }
  const date = new Date(trialEndsAt);
  return Number.isNaN(date.getTime()) ? null : { trialEndsAt: date, signature };
}

export async function subscribeToPlan(
  plan: 'monthly' | 'annual',
  formData: FormData,
  deps?: Partial<SubscribeActionsDeps>,
): Promise<void> {
  const d = await getDeps(deps);
  const form = SubscribeFormSchema.safeParse({
    disclosureVersion: formData.get('disclosureVersion'),
    hasTrial: formData.get('hasTrial'),
    renewalOptIn: formData.get('renewalOptIn'),
  });
  if (!form.success) {
    await d.reportRefusal(incompleteForm('createCheckoutSession', form.error));
    return d.redirectFn(toPricingRoute({ checkout: 'error', plan }));
  }

  const hasTrial = form.data.hasTrial === 'true';
  const trialOffer = readTrialOffer(formData);
  if (hasTrial && !trialOffer) {
    await d.reportRefusal({
      request: 'createCheckoutSession',
      message: 'The trial came without its end or signature',
      fields: ['trialEndsAt', 'trialOfferSignature'],
    });
  }

  // BUG-411: a complete form without this field comes from a page opened before
  // the release that added it. Show the current offer and ask again.
  const shownTo = formData.get('shownTo');
  if (typeof shownTo !== 'string') {
    return d.redirectFn(toPricingRoute({ checkout: 'offer_changed', plan }));
  }

  return runSubscribeAction(
    {
      plan,
      expectedOffer: {
        shownTo,
        disclosureVersion: form.data.disclosureVersion,
        hasTrial,
        ...(trialOffer ? { trialOffer } : {}),
      },
      renewalOptIn: true,
    },
    d,
  );
}
