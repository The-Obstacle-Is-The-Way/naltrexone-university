import { resolveCheckoutDisclosure } from '@/lib/checkout-disclosures';
import {
  ClerkAuthGateway,
  type ClerkUserLookup,
  CooldownOperationalAlerts,
  createGithubScheduledWorkflows,
  createResendWebhookVerifier,
  createSignedOutReader,
  DrizzleRateLimiter,
  HmacTrialOfferSigner,
  LocalAlertCooldown,
  OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX,
  ResendTransactionalEmailGateway,
  StripePaymentGateway,
} from '@/src/adapters/gateways';
import { sendOperationalAlertEvent } from '@/src/adapters/shared/operational-alert-events';

import type {
  ContainerPrimitives,
  GatewayFactories,
  RepositoryFactories,
  StripePriceIds,
} from './types';

// DEBT-505: containers are built per request, so the in-process alert
// cooldown lives here, one per server process.
const processAlertCooldown = new LocalAlertCooldown();

// DEBT-505: the repository whose scheduled workflows the renewal job checks.
const GITHUB_REPOSITORY = 'The-Obstacle-Is-The-Way/naltrexone-university';

export function createGatewayFactories(input: {
  primitives: ContainerPrimitives;
  repositories: RepositoryFactories;
  stripePriceIds: StripePriceIds;
  getSessionClerkUserId: () => Promise<string | null>;
  getClerkUserById: ClerkUserLookup;
}): GatewayFactories {
  const {
    primitives,
    repositories,
    getSessionClerkUserId,
    getClerkUserById,
    stripePriceIds,
  } = input;

  const createOperationalAlerts = () =>
    new CooldownOperationalAlerts({
      rateLimiter: new DrizzleRateLimiter(
        primitives.db,
        primitives.now,
        primitives.logger,
      ),
      send: sendOperationalAlertEvent,
      logger: primitives.logger,
      now: primitives.now,
      localCooldown: processAlertCooldown,
      keyPrefix: OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX,
    });

  return {
    createAuthGateway: () =>
      new ClerkAuthGateway({
        userRepository: repositories.createUserRepository(),
        deletedClerkUsers: repositories.createDeletedClerkUserRepository(),
        getSessionClerkUserId,
        getClerkUserById,
        logger: primitives.logger,
      }),
    createOperationalAlerts,
    createScheduledWorkflows: () =>
      createGithubScheduledWorkflows({
        repository: GITHUB_REPOSITORY,
        token: primitives.env.GITHUB_READ_TOKEN,
      }),
    createSignedOutReader: () => createSignedOutReader(),
    createPaymentGateway: () =>
      new StripePaymentGateway({
        stripe: primitives.getStripe(),
        budget: primitives.stripeBudget,
        webhookSecret: primitives.env.STRIPE_WEBHOOK_SECRET,
        nextWebhookSecret: primitives.env.STRIPE_WEBHOOK_SECRET_NEXT,
        consentStateSecret: primitives.env.CONSENT_STATE_SECRET,
        webhookE2EOwner: primitives.env.STRIPE_WEBHOOK_E2E_OWNER,
        priceIds: stripePriceIds,
        logger: primitives.logger,
        operationalAlerts: createOperationalAlerts(),
        resolveCheckoutDisclosure,
        sha256Hasher: primitives.sha256Hasher,
      }),
    createRateLimiter: () =>
      new DrizzleRateLimiter(primitives.db, primitives.now, primitives.logger),
    createSha256Hasher: () => primitives.sha256Hasher,
    createTrialOfferSigner: () =>
      new HmacTrialOfferSigner(primitives.env.CONSENT_STATE_SECRET),
    createTransactionalEmailGateway: () =>
      new ResendTransactionalEmailGateway({
        apiKey: primitives.env.RESEND_API_KEY,
      }),
    createResendWebhookVerifier: () =>
      createResendWebhookVerifier({
        apiKey: primitives.env.RESEND_API_KEY,
        webhookSecret: primitives.env.RESEND_WEBHOOK_SECRET,
      }),
  };
}
