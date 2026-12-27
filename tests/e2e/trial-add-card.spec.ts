import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { formatRenewalNoticeCutoff } from '@/src/application/shared/renewal-notice-email-format';
import { quoteTrialEnd } from '@/src/domain/services';
import {
  E2E_CLERK_AUTH_STATE_PATH,
  signInWithClerkPassword,
} from './helpers/clerk-auth';
import { test } from './helpers/clerk-auth-test';
import { runE2EUserStateReset } from './helpers/reset-e2e-user-state';
import { createStripeTestClient } from './helpers/stripe-test-client';
import {
  type E2EEntitlementSnapshot,
  ensureSubscribed,
  removeE2EUserEntitlement,
  restoreE2EUserEntitlement,
} from './helpers/subscription';
import {
  deleteE2ETrialCheckoutConsent,
  seedE2ETrialCheckoutConsent,
} from './helpers/trial-checkout-consent';

test.use({ storageState: E2E_CLERK_AUTH_STATE_PATH });

const CHECKOUT_SESSION_ID_PATTERN = /\/(cs_test_[A-Za-z0-9]+)/;

// DEBT-468: the trial banner's add-card button starts a setup-mode Checkout
// Session (createTrialPaymentMethodSetupSession). The shared user's own row is
// switched to a trial for this case only; the Session is expired and the row
// restored afterwards, so nothing accumulates on the shared Stripe customer.
test.describe('trial add-card', () => {
  // Clerk sign-in plus a real Checkout Session creation can exceed the default budget.
  test.setTimeout(120_000);

  let entitlementSnapshot: E2EEntitlementSnapshot | null = null;
  let setupSessionId: string | null = null;
  let consentRecordId: string | null = null;

  test.beforeEach(async () => {
    entitlementSnapshot = null;
    setupSessionId = null;
    consentRecordId = null;
    await runE2EUserStateReset();
  });

  // The shared user's row matters to every later test; an open Session only
  // lapses on its own. Restore first, and run the other cleanups even if that
  // fails.
  test.afterEach(async () => {
    const snapshot = entitlementSnapshot;
    const sessionId = setupSessionId;
    const consentId = consentRecordId;
    entitlementSnapshot = null;
    setupSessionId = null;
    consentRecordId = null;
    try {
      if (snapshot) await restoreE2EUserEntitlement(snapshot);
    } finally {
      try {
        if (consentId) await deleteE2ETrialCheckoutConsent(consentId);
      } finally {
        if (sessionId) {
          await createStripeTestClient().checkout.sessions.expire(sessionId);
        }
      }
    }
  });

  test('a trialing user reaches Stripe Checkout to add a card', async ({
    page,
  }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    const snapshot = await removeE2EUserEntitlement();
    entitlementSnapshot = snapshot;
    // A fresh Subscription id keys a fresh Checkout idempotency key, so runs
    // never replay each other's Sessions on the shared customer.
    const stripeSubscriptionId = `sub_e2e_add_card_${randomUUID().replaceAll('-', '')}`;
    const trialEndsAt = quoteTrialEnd(new Date());
    await restoreE2EUserEntitlement({
      ...snapshot,
      stripeSubscriptionId,
      status: 'trialing',
      currentPeriodEnd: trialEndsAt,
    });
    consentRecordId = await seedE2ETrialCheckoutConsent({
      userId: snapshot.userId,
      stripeSubscriptionId,
      trialEndsAt,
    });

    await page.goto('/app/dashboard');
    await page
      .getByRole('button', { name: 'Add a card to keep access' })
      .click();
    // DEBT-414 F03b: the add-card terms and a separate, unchecked renewal
    // opt-in, in the same consent dialog as checkout.
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('checkbox')).not.toBeChecked();
    // DEBT-414 F19b: the terms name the exact instant the first charge is due.
    await expect(
      dialog.getByText(
        `$29 per month starting ${formatRenewalNoticeCutoff(trialEndsAt)}`,
        { exact: false },
      ),
    ).toBeVisible();
    await dialog.getByRole('checkbox').check();
    await dialog
      .getByRole('button', { name: 'Add a card', exact: true })
      .click();

    // Stripe owns everything after this origin boundary. Required CI stops at
    // the committed URL and does not wait on Stripe's own page load.
    await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, {
      waitUntil: 'commit',
      timeout: 30_000,
    });
    const [, sessionId] = page.url().match(CHECKOUT_SESSION_ID_PATTERN) ?? [];
    expect(sessionId, 'Checkout URL carries a test-mode Session id').toMatch(
      /^cs_test_/,
    );
    setupSessionId = sessionId ?? null;

    const session = await createStripeTestClient().checkout.sessions.retrieve(
      String(sessionId),
    );
    expect(session).toMatchObject({ mode: 'setup', status: 'open' });
  });
});
