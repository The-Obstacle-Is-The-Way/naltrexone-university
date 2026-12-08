import { createHash } from 'node:crypto';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '@/lib/stripe-api-version';
import {
  constructStripeWebhookEvent,
  webhookSignatureFailureReason,
} from './stripe-webhook-signature';

// The real SDK signs and verifies offline (an HMAC over the payload), so these
// cases prove real signatures, not a double's.
const stripe = new Stripe('sk_test_signature_only', {
  apiVersion: STRIPE_API_VERSION,
});
const CURRENT_SECRET = 'whsec_current_endpoint';
const NEXT_SECRET = 'whsec_next_endpoint';
const payload = JSON.stringify({
  id: 'evt_signature',
  object: 'event',
  type: 'invoice.updated',
  data: { object: {} },
});

function signedBy(secret: string): string {
  return stripe.webhooks.generateTestHeaderString({ payload, secret });
}

// Stripe adds unsigned debug entries to some deliveries' headers: a masked
// signing secret, the endpoint's ID and the end of the body's SHA-256
// (docs.stripe.com/webhooks/signature). stripe-node 23.2.0 words a mismatch
// from them.
function withDebugEntries(
  header: string,
  entries: Record<string, string>,
): string {
  return [
    header,
    ...Object.entries(entries).map(([key, value]) => `${key}=${value}`),
  ].join(',');
}

function maskedLikeStripe(secret: string): string {
  const shown = 4;
  const prefix = 'whsec_';
  return `${prefix}${'*'.repeat(secret.length - prefix.length - shown)}${secret.slice(-shown)}`;
}

function sha256Ending(body: string): string {
  return createHash('sha256').update(body).digest('hex').slice(-8);
}

function construct(signature: string, nextSecret?: string) {
  return constructStripeWebhookEvent({
    webhooks: stripe.webhooks,
    rawBody: payload,
    signature,
    secret: CURRENT_SECRET,
    nextSecret,
  });
}

describe('constructStripeWebhookEvent', () => {
  it('accepts an event signed with the configured secret', () => {
    expect(construct(signedBy(CURRENT_SECRET))).toMatchObject({
      id: 'evt_signature',
    });
  });

  it("accepts the next endpoint's event while a migration configures its secret", () => {
    expect(construct(signedBy(NEXT_SECRET), NEXT_SECRET)).toMatchObject({
      id: 'evt_signature',
    });
  });

  it("keeps accepting the configured endpoint's event while the next secret is set", () => {
    expect(construct(signedBy(CURRENT_SECRET), NEXT_SECRET)).toMatchObject({
      id: 'evt_signature',
    });
  });

  it("rejects the next endpoint's event when no next secret is configured", () => {
    expect(() => construct(signedBy(NEXT_SECRET))).toThrow(
      /No signatures found matching the expected signature/,
    );
  });

  it("rejects an event signed with neither secret, giving the configured secret's reason", () => {
    const stale = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: CURRENT_SECRET,
      timestamp: Math.floor(Date.now() / 1000) - 3600,
    });

    // The configured secret matches but the timestamp is outside tolerance;
    // the next secret matches nothing. The configured secret's reason is the
    // one that tells a stale delivery from a forgery.
    expect(() => construct(stale, NEXT_SECRET)).toThrow(
      /Timestamp outside the tolerance zone/,
    );
  });
});

// BUG-325: the log keeps a fixed reason, which tells a misconfigured secret
// or a stale delivery from a forgery, but never Stripe's free text.
describe('webhookSignatureFailureReason', () => {
  function reasonFor(signature: string, secret = CURRENT_SECRET): string {
    try {
      constructStripeWebhookEvent({
        webhooks: stripe.webhooks,
        rawBody: payload,
        signature,
        secret,
      });
    } catch (error) {
      return webhookSignatureFailureReason(error);
    }
    throw new Error('Expected verification to fail');
  }

  it.each([
    {
      name: 'a forged signature',
      signature: () => signedBy('whsec_forged'),
      reason: 'no_matching_signature',
    },
    {
      // The SDK's text for this case names the configured secret's length
      // and last four characters.
      name: "a delivery whose debug entries name another endpoint's secret",
      signature: () =>
        withDebugEntries(signedBy('whsec_forged'), {
          secret: maskedLikeStripe('whsec_forged'),
          destination: 'we_other_endpoint',
        }),
      reason: 'no_matching_signature',
    },
    {
      name: 'a delivery whose debug entries name another request body',
      signature: () => {
        const sentBody = `${payload} `;
        return withDebugEntries(
          stripe.webhooks.generateTestHeaderString({
            payload: sentBody,
            secret: CURRENT_SECRET,
          }),
          {
            secret: maskedLikeStripe(CURRENT_SECRET),
            payload: sha256Ending(sentBody),
          },
        );
      },
      reason: 'no_matching_signature',
    },
    {
      name: 'a stale delivery',
      signature: () =>
        stripe.webhooks.generateTestHeaderString({
          payload,
          secret: CURRENT_SECRET,
          timestamp: Math.floor(Date.now() / 1000) - 3600,
        }),
      reason: 'timestamp_outside_tolerance',
    },
    {
      name: 'an unparseable header',
      signature: () => 'not-a-stripe-header',
      reason: 'unparseable_header',
    },
    {
      name: 'a header without the v1 scheme',
      signature: () => 't=1,v0=abc',
      reason: 'unparseable_header',
    },
  ])('names $name as $reason', ({ signature, reason }) => {
    expect(reasonFor(signature())).toBe(reason);
  });

  it('names a missing signing secret as missing_secret', () => {
    expect(reasonFor(signedBy(CURRENT_SECRET), '')).toBe('missing_secret');
  });

  it('names any other failure as other, without its text', () => {
    expect(webhookSignatureFailureReason(new Error('whsec_secret_text'))).toBe(
      'other',
    );
    expect(webhookSignatureFailureReason('not an error')).toBe('other');
  });
});
