import { randomUUID } from 'node:crypto';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type {
  BillingPortalConfigurationCreateParams,
  StripeBillingPortalConfiguration,
  StripeClient,
} from '@/src/adapters/shared/stripe-types';
import { ApplicationError } from '@/src/application/errors';
import type { PortalProfile } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { StripeCallBudget } from './stripe-call-budget';
import { isLastingStripeRefusal } from './stripe-errors';
import { resolveCardOnlyPaymentMethodConfigurationId } from './stripe-payment-method-configurations';
import { callStripeWithRetry } from './stripe-retry';

// DEBT-414 F05: the portal's features are set here, not in the Dashboard's
// default configuration. Changing any feature requires a new version, so
// the adapter creates a new configuration instead of reusing one whose
// features differ. 2026-11-28 (BUG-385): the paid profile names the
// card-only payment-method configuration.
export const PORTAL_CONFIGURATION_VERSION = '2026-11-28';

const PROFILE_METADATA_KEY = 'app_portal_profile';
const VERSION_METADATA_KEY = 'app_portal_version';
const LIST_PAGE_SIZE = 100;

// The paid profile names the card-only payment-method configuration, or,
// when none can be had, goes without payment-method updates (null), so a
// paying customer can still cancel.
export type PortalConfigurationTarget =
  | { profile: 'trial' }
  | { profile: 'paid'; paymentMethodConfigurationId: string | null };

export function portalConfigurationParams(
  target: PortalConfigurationTarget,
): BillingPortalConfigurationCreateParams {
  const { profile } = target;
  return {
    features: {
      customer_update: {
        enabled: true,
        allowed_updates: ['name', 'email', 'address', 'phone'],
      },
      invoice_history: { enabled: true },
      // A trial's first card comes only through the add-card flow, which
      // records consent to be charged. A paying customer may replace a card,
      // only with a card (BUG-385).
      payment_method_update:
        target.profile === 'paid' && target.paymentMethodConfigurationId
          ? {
              enabled: true,
              payment_method_configuration: target.paymentMethodConfigurationId,
            }
          : { enabled: false },
      subscription_cancel: {
        enabled: true,
        mode: 'at_period_end',
        proration_behavior: 'none',
        cancellation_reason: {
          enabled: true,
          options: ['too_expensive', 'switched_service', 'unused', 'other'],
        },
      },
      // Plan changes would change an existing subscriber's price, which
      // DEBT-414 keeps frozen.
      subscription_update: { enabled: false },
    },
    metadata: {
      [PROFILE_METADATA_KEY]: profile,
      [VERSION_METADATA_KEY]: PORTAL_CONFIGURATION_VERSION,
    },
  };
}

function isTargetConfiguration(
  configuration: StripeBillingPortalConfiguration,
  target: PortalConfigurationTarget,
): boolean {
  return (
    configuration.metadata?.[PROFILE_METADATA_KEY] === target.profile &&
    configuration.metadata?.[VERSION_METADATA_KEY] ===
      PORTAL_CONFIGURATION_VERSION &&
    (target.profile === 'trial' ||
      (target.paymentMethodConfigurationId === null
        ? !configuration.features.payment_method_update.enabled
        : configuration.features.payment_method_update.enabled &&
          configuration.features.payment_method_update
            .payment_method_configuration ===
            target.paymentMethodConfigurationId))
  );
}

// Metadata identifies a profile. Check what Stripe will actually allow
// before opening either management or a direct cancellation review.
function checkedConfigurationId(
  configuration: StripeBillingPortalConfiguration,
  profile: PortalProfile,
): string {
  const { subscription_cancel, subscription_update, payment_method_update } =
    configuration.features;
  if (
    !subscription_cancel.enabled ||
    subscription_cancel.mode !== 'at_period_end' ||
    subscription_cancel.proration_behavior !== 'none' ||
    !subscription_cancel.cancellation_reason.enabled ||
    subscription_update.enabled ||
    (profile === 'trial' && payment_method_update.enabled)
  ) {
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe billing portal features do not match the subscription profile',
    );
  }
  return configuration.id;
}

// The account's lasting refusal of the card-only configuration must not
// take the portal, and its cancel, away from a paying customer.
async function resolvePaidPaymentMethodConfigurationId({
  stripe,
  logger,
  budget,
}: {
  stripe: StripeClient;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<string | null> {
  try {
    return await resolveCardOnlyPaymentMethodConfigurationId({
      stripe,
      logger,
      budget,
    });
  } catch (error) {
    if (!isLastingStripeRefusal(error)) throw error;
    logger.error(
      { cause: projectSafeErrorDiagnostics(error) },
      'Could not resolve the card-only payment-method configuration; the paid portal goes without payment-method updates',
    );
    return null;
  }
}

// Finds the active configuration for the profile and version, or creates it.
// Each creation has its own idempotency key, reused only across its retries:
// a shared key would replay the saved response of a configuration deactivated
// since (#1175 review). Concurrent first requests may therefore create two; the
// oldest is chosen every time.
export async function resolvePortalConfigurationId({
  stripe,
  profile,
  logger,
  budget,
}: {
  stripe: StripeClient;
  profile: PortalProfile;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<string> {
  const target: PortalConfigurationTarget =
    profile === 'paid'
      ? {
          profile,
          paymentMethodConfigurationId:
            await resolvePaidPaymentMethodConfigurationId({
              stripe,
              logger,
              budget,
            }),
        }
      : { profile };
  const { configurations } = stripe.billingPortal;
  const matches: StripeBillingPortalConfiguration[] = [];
  let startingAfter: string | undefined;
  do {
    const cursor = startingAfter;
    const page = await callStripeWithRetry({
      operation: 'billingPortal.configurations.list',
      fn: () =>
        configurations.list({
          active: true,
          limit: LIST_PAGE_SIZE,
          ...(cursor ? { starting_after: cursor } : {}),
        }),
      logger,
      budget,
    });
    matches.push(
      ...page.data.filter((configuration) =>
        isTargetConfiguration(configuration, target),
      ),
    );
    startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
  } while (startingAfter);

  const [oldest] = matches.sort((a, b) => a.created - b.created);
  if (oldest) return checkedConfigurationId(oldest, profile);

  const idempotencyKey = `portal_configuration:${profile}:${PORTAL_CONFIGURATION_VERSION}:${randomUUID()}`;
  const created = await callStripeWithRetry({
    operation: 'billingPortal.configurations.create',
    fn: () =>
      configurations.create(portalConfigurationParams(target), {
        idempotencyKey,
      }),
    logger,
    budget,
  });
  return checkedConfigurationId(created, profile);
}
