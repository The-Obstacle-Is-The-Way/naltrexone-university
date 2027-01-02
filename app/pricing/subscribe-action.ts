import { toPricingRoute, toSignUpRedirectRoute } from '@/lib/routes';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { createCheckoutSession } from '@/src/adapters/controllers/billing-controller';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import { ApplicationConflictReasons } from '@/src/application/errors';
import { errorDiagnosticPolicy } from '@/src/application/errors/error-diagnostic-policy';

type RedirectFn = (url: string) => never;

type LogErrorFn = (context: Record<string, unknown>, msg: string) => void;

// It carries no request key (ADR-015): a key replays the first submit's Stripe
// page for a day, even after a submit for another offer has replaced it. The
// gateway already gives repeated submits of one offer the same live page.
type SubscribeActionInput = Omit<
  RequestOf<typeof createCheckoutSession>,
  'idempotencyKey'
>;

type SubscribeActionDeps = {
  createCheckoutSessionFn: (
    input: SubscribeActionInput,
  ) => Promise<ActionResult<{ url: string }>>;
  redirectFn: RedirectFn;
  logError?: LogErrorFn;
  logWarn?: LogErrorFn;
};

export async function runSubscribeAction(
  input: SubscribeActionInput,
  deps: SubscribeActionDeps,
): Promise<void> {
  const result = await deps.createCheckoutSessionFn({
    plan: input.plan,
    expectedOffer: input.expectedOffer,
    renewalOptIn: input.renewalOptIn,
  });
  if (result.ok) return deps.redirectFn(result.data.url);

  if (result.error.code === 'UNAUTHENTICATED') {
    return deps.redirectFn(
      toSignUpRedirectRoute(toPricingRoute({ plan: input.plan })),
    );
  }

  // BUG-321: the checkout's sync has recorded what Stripe holds, so the page
  // shows it from the database; this parameter only adds a notice when the
  // record is still missing.
  if (result.error.code === 'ALREADY_SUBSCRIBED') {
    return deps.redirectFn(toPricingRoute({ checkout: 'already_subscribed' }));
  }

  if (result.error.code === 'RATE_LIMITED') {
    return deps.redirectFn(toPricingRoute({ checkout: 'rate_limited' }));
  }

  // BUG-325: never the caller's text; the messages are the app's own. A
  // refused input comes from a page that is broken or out of date, a forgery,
  // or an offer that changed since the page loaded, so it is a warning, not a
  // checkout failure.
  const context = {
    plan: input.plan,
    errorCode: result.error.code,
  };
  if (result.error.code === 'VALIDATION_ERROR') {
    deps.logWarn?.(context, 'Stripe checkout refused its input');
  } else if (errorDiagnosticPolicy(result.error.code).logLevel === null) {
    deps.logError?.(context, 'Stripe checkout failed');
  }

  // DEBT-414 F19b: the page reads the current offer, so its dialog reopens
  // with the terms that replaced the refused ones.
  const checkout =
    result.error.details?.reason ===
    ApplicationConflictReasons.SubscriptionOfferChanged
      ? 'offer_changed'
      : 'error';
  return deps.redirectFn(toPricingRoute({ checkout, plan: input.plan }));
}
