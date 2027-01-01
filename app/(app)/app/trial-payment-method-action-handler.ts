import { redirect } from 'next/navigation';
import { z } from 'zod';
import { logger as appLogger } from '@/lib/logger';
import {
  incompleteForm,
  type ReportRefusal,
  reportRefusedRequest,
} from '@/lib/report-refused-request';
import {
  ROUTES,
  TRIAL_CARD_REFUSED_ROUTE,
  toSignUpRedirectRoute,
} from '@/lib/routes';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { createTrialPaymentMethodSetupSession } from '@/src/adapters/controllers/billing-controller';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import { zDisclosureVersion, zUuid } from '@/src/adapters/shared/zod-schemas';
import { errorDiagnosticPolicy } from '@/src/application/errors/error-diagnostic-policy';

type CreateSessionFn = (
  input: RequestOf<typeof createTrialPaymentMethodSetupSession>,
) => Promise<ActionResult<{ url: string }>>;

/** A refusal, for the page to act on. Every other outcome leaves the app. */
export type TrialPaymentMethodOutcome = { refused: true } | undefined;

export type TrialPaymentMethodActionDeps = {
  createSessionFn: CreateSessionFn;
  redirectFn: (url: string) => never;
  reportRefusal: ReportRefusal;
};

const REFUSED: TrialPaymentMethodOutcome = { refused: true };

// DEBT-414 F03b: the add-card dialog posts whom it was shown to (BUG-411), the
// displayed terms' version, the trial end they name (F19b) and the separate
// renewal opt-in. All are required before Stripe.
const TrialPaymentMethodActionInputSchema = z
  .object({
    idempotencyKey: zUuid.optional(),
    shownTo: zUuid.optional(),
    plan: z.enum(['monthly', 'annual']),
    disclosureVersion: zDisclosureVersion,
    trialEndsAt: z.iso.datetime().transform((value) => new Date(value)),
    renewalOptIn: z.literal('yes'),
  })
  .strict();

const defaultDeps: TrialPaymentMethodActionDeps = {
  createSessionFn: createTrialPaymentMethodSetupSession,
  redirectFn: redirect,
  reportRefusal: reportRefusedRequest,
};

export async function executeCreateTrialPaymentMethodAction(
  formData: FormData,
  deps: TrialPaymentMethodActionDeps = defaultDeps,
): Promise<TrialPaymentMethodOutcome> {
  const rawKey = formData.get('idempotencyKey');
  const parsed = TrialPaymentMethodActionInputSchema.safeParse({
    idempotencyKey:
      typeof rawKey === 'string' && rawKey.length > 0 ? rawKey : undefined,
    shownTo: formData.get('shownTo') ?? undefined,
    plan: formData.get('plan'),
    disclosureVersion: formData.get('disclosureVersion'),
    trialEndsAt: formData.get('trialEndsAt'),
    renewalOptIn: formData.get('renewalOptIn'),
  });
  if (!parsed.success) {
    await deps.reportRefusal(
      incompleteForm('createTrialPaymentMethodSetupSession', parsed.error),
    );
    return REFUSED;
  }
  // BUG-411: a complete form without this field comes from a page opened before
  // the release that added it. That page cannot read a refusal, but follows a
  // redirect.
  const { shownTo } = parsed.data;
  if (!shownTo) return deps.redirectFn(TRIAL_CARD_REFUSED_ROUTE);

  const result = await deps.createSessionFn({
    ...(parsed.data.idempotencyKey
      ? { idempotencyKey: parsed.data.idempotencyKey }
      : {}),
    termsShownTo: shownTo,
    expectedPlan: parsed.data.plan,
    expectedDisclosureVersion: parsed.data.disclosureVersion,
    expectedTrialEndsAt: parsed.data.trialEndsAt,
    renewalOptIn: true,
  });
  if (result.ok) return deps.redirectFn(result.data.url);
  if (result.error.code === 'UNAUTHENTICATED') {
    return deps.redirectFn(toSignUpRedirectRoute(ROUTES.APP_BILLING));
  }

  try {
    if (errorDiagnosticPolicy(result.error.code).logLevel === null) {
      appLogger.error(
        { errorCode: result.error.code },
        'Trial payment-method setup failed',
      );
    }
  } catch {
    // Logging must not replace the refusal.
  }
  return REFUSED;
}
