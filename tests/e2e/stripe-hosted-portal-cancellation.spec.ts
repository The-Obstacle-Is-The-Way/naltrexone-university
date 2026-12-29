import { expect, type Locator, type Page } from '@playwright/test';
import {
  E2E_CLERK_AUTH_STATE_PATH,
  signInWithClerkPassword,
} from './helpers/clerk-auth';
import { test } from './helpers/clerk-auth-test';
import {
  type E2ELocalSubscription,
  readE2ELocalSubscription,
  readE2EStripeSubscription,
} from './helpers/portal-cancellation';
import { runE2EUserStateReset } from './helpers/reset-e2e-user-state';
import {
  findLatestStripeEvent,
  replayStripeEventToLocalApp,
} from './helpers/stripe-event-replay';
import { completeNoCardTrialCheckout } from './helpers/stripe-hosted-checkout';
import {
  resetE2EUserToFirstTimer,
  restoreE2EUserPaidSubscription,
} from './helpers/subscription';

test.use({ storageState: E2E_CLERK_AUTH_STATE_PATH });

// DEBT-414 F04: observational evidence that a learner can cancel in the
// Billing portal without obstruction, that renewal stops, and that access
// continues to the end of the period. Stripe owns the portal's DOM, so this
// file belongs only to the scheduled/manual stripe-hosted project.
//
// Since 2026-12-08 (#1828) Stripe's portal opens on an overview that lists
// each plan, with Overview, Wallet and History tabs. A plan's own page holds
// its cancel link and its card change; the Wallet holds the add-card link.

function activePlans(page: Page): Locator {
  return page
    .getByRole('region', { name: 'Active plans', exact: true })
    .getByRole('link');
}

function cardChangeLinks(page: Page): Locator {
  return page.getByRole('main').getByRole('link', { name: /payment method/i });
}

function portalTab(page: Page, name: 'Overview' | 'Wallet'): Locator {
  return page
    .getByRole('navigation', { name: 'Customer portal navigation' })
    .getByRole('link', { name });
}

async function openPortal(page: Page): Promise<void> {
  await page.goto('/app/billing');
  await page.getByRole('button', { name: 'Manage in Stripe' }).click();
  // Allow the action's 25-second Stripe budget for profile lookup and session
  // creation, then the browser's redirect to the portal.
  await expect(page).toHaveURL(/^https:\/\/billing\.stripe\.com\//, {
    timeout: 30_000,
  });
  // The URL commits before the portal renders: behind a spinner, Stripe first
  // loads the session's data and then one more script. Locally that took about
  // 9.5 seconds on 2026-10-30, past the 5-second default, so wait for the
  // overview's plan list, as the hosted Checkout helpers wait for Stripe's
  // first control. Each case holds exactly one plan.
  await expect(activePlans(page)).toHaveCount(1, { timeout: 30_000 });
}

// The plan's page, where its cancel link and card change are.
async function openPlan(page: Page): Promise<void> {
  await portalTab(page, 'Overview').click();
  await activePlans(page).click();
  await expect(page.getByRole('link', { name: 'Cancel plan' })).toBeVisible();
}

// DEBT-414 F05 in the Wallet. A paid subscriber may add a card there. A
// no-card trial's Wallet says it cannot, in the section that would hold the
// add link, so the link's absence is read once that section has rendered.
async function expectWalletCardChange(
  page: Page,
  offered: boolean,
): Promise<void> {
  await portalTab(page, 'Wallet').click();
  if (offered) {
    await expect(
      page.getByRole('link', { name: 'Add payment method' }),
    ).toBeVisible();
    return;
  }
  await expect(
    page.getByText(/Payment methods can.t be added in this portal/),
  ).toBeVisible();
  await expect(cardChangeLinks(page)).toHaveCount(0);
}

// DEBT-414 F05 on the plan's page. Its Payment method section shows with a
// card and without one, so the change link is read once that section has
// rendered.
async function expectPlanCardChange(
  page: Page,
  offered: boolean,
): Promise<void> {
  await expect(
    page.getByRole('heading', { name: 'Payment method', exact: true }),
  ).toBeVisible();
  if (offered) {
    await expect(
      page.getByRole('link', { name: 'Change payment method' }),
    ).toBeVisible();
  } else {
    await expect(cardChangeLinks(page)).toHaveCount(0);
  }
}

// DEBT-549: the app action goes straight to the review. Leave it once,
// then confirm on a second visit, without answering the optional question.
async function cancelFromBilling(
  page: Page,
  local: E2ELocalSubscription,
  initial: Awaited<ReturnType<typeof readE2EStripeSubscription>>,
): Promise<void> {
  const subscriptionId = local.id;
  await page.goto('/app/billing?intent=cancel');
  await expect(page).toHaveURL('/app/billing?intent=cancel');
  const billing = new URL(page.url());
  const onBilling = (url: URL) =>
    url.origin === billing.origin && url.pathname === '/app/billing';
  const cancel = page.getByRole('button', { name: 'Cancel subscription' });
  await expect(cancel).toBeVisible();
  await page.reload();
  await expect(cancel).toBeVisible();
  expect(await readE2EStripeSubscription(subscriptionId)).toEqual(initial);

  async function review() {
    await cancel.press('Enter');
    // The subscription read, profile check and new session share a 25-second
    // Stripe budget. The browser still has to follow the redirect.
    await expect(page).toHaveURL(/^https:\/\/billing\.stripe\.com\//, {
      timeout: 30_000,
    });
    // After navigation Stripe still loads the session data and scripts. As
    // in openPortal, allow for a hosted page slower than the default wait.
    await expect(
      page.getByRole('heading', { name: 'Review your changes' }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByRole('heading', { name: 'Reason for cancellation (optional)' }),
    ).toBeVisible();
    expect(await readE2EStripeSubscription(subscriptionId)).toEqual(initial);
  }
  await review();
  const abandoned = page.url();
  // Stripe labels the visible Back link with the destination.
  await page.getByRole('link', { name: 'Return to Addiction Boards' }).click();
  await expect(page).toHaveURL(onBilling);
  await review();
  expect(page.url() === abandoned).toBe(false);
  await page.getByRole('button', { name: 'Cancel plan' }).click();
  // Stripe saves the change before it renders confirmation.
  await expect(
    page.getByRole('heading', { name: 'Plan canceled' }),
  ).toBeVisible({ timeout: 15_000 });
  await page
    .getByRole('button', { name: 'Return to Addiction Boards' })
    .click();
  await expect(page).toHaveURL(onBilling);
  // A return URL alone is no evidence of cancellation. Localhost has not
  // received Stripe's update yet.
  const returned = await readE2ELocalSubscription();
  expect(returned.cancelAtPeriodEnd).toBe(false);
  expect(returned.id === local.id).toBe(true);
  expect(returned.currentPeriodEnd).toEqual(local.currentPeriodEnd);
}

async function expectReactivationAvailable(page: Page): Promise<void> {
  await expect(
    page.getByRole('button', { name: 'Cancel subscription' }),
  ).toHaveCount(0);
  await openPortal(page);
  await activePlans(page).click();
  await expect(
    page.getByRole('link', { name: 'Reactivate plan' }),
  ).toBeVisible();
}

async function syncCancellationToApp(
  page: Page,
  subscriptionId: string,
  createdSince: number,
): Promise<void> {
  const event = await findLatestStripeEvent({
    type: 'customer.subscription.updated',
    objectId: subscriptionId,
    createdSince,
  });
  await replayStripeEventToLocalApp(page, event);
  expect((await readE2ELocalSubscription()).id === subscriptionId).toBe(true);
}

async function expectStoredCancellation(scheduled: boolean): Promise<void> {
  await expect
    .poll(async () => (await readE2ELocalSubscription()).cancelAtPeriodEnd, {
      timeout: 15_000,
    })
    .toBe(scheduled);
}

test.describe
  .serial('Billing-portal cancellation', () => {
    // Beyond a signed-in flow, each case resets the user to a first-timer
    // before and after, restores the paid subscription, works through the
    // Stripe-hosted portal, visits direct review twice and replays the signed webhook.
    test.setTimeout(150_000);

    // Hosted Checkout's trial subscription carries no owner tag, so only a
    // full first-timer reset clears it. Every case starts and ends there, then
    // restores the shared paid subscription, as the trial-start lane does.
    test.beforeEach(async () => {
      await runE2EUserStateReset();
      await resetE2EUserToFirstTimer();
    });

    test.afterEach(async () => {
      await resetE2EUserToFirstTimer();
      await restoreE2EUserPaidSubscription();
    });

    test('a paid subscriber cancels without obstruction; renewal stops and access continues to the period end', async ({
      page,
    }) => {
      await restoreE2EUserPaidSubscription();
      await signInWithClerkPassword(page);
      const before = await readE2ELocalSubscription();
      const stripeBefore = await readE2EStripeSubscription(before.id);
      expect(stripeBefore).toMatchObject({
        status: 'active',
        cancelAt: null,
        cancelAtPeriodEnd: false,
      });
      const startedAt = Math.floor(Date.now() / 1000) - 1;

      await openPortal(page);
      // DEBT-414 F05: a paying subscriber may still add or change a card,
      // in the Wallet and on the plan's page.
      await expectWalletCardChange(page, true);
      await openPlan(page);
      await expectPlanCardChange(page, true);
      await cancelFromBilling(page, before, stripeBefore);

      // Stripe: renewal stops at the end of the current period, which is
      // unchanged, and the subscription stays active until then.
      await expect
        .poll(async () => (await readE2EStripeSubscription(before.id)).cancelAt)
        .toBe(stripeBefore.currentPeriodEnd);
      expect(await readE2EStripeSubscription(before.id)).toMatchObject({
        status: 'active',
        currentPeriodEnd: stripeBefore.currentPeriodEnd,
      });

      // The app: Stripe's real event, replayed through the signed webhook,
      // records the cancellation, and the learner keeps access.
      await syncCancellationToApp(page, before.id, startedAt);
      await expectStoredCancellation(true);
      expect(await readE2ELocalSubscription()).toMatchObject({
        status: 'active',
        currentPeriodEnd: before.currentPeriodEnd,
      });
      await page.goto('/app/billing');
      await expect(page.getByText('Cancellation scheduled')).toBeVisible();
      await expect(
        page.getByText("You'll keep access until then.", { exact: false }),
      ).toBeVisible();
      await expectReactivationAvailable(page);
      await page.goto('/app/dashboard');
      await expect(page).toHaveURL(/\/app\/dashboard/);
    });

    test('a trial learner meets no payment-method update in the portal, and cancelling keeps access to the trial end', async ({
      page,
    }) => {
      await signInWithClerkPassword(page);
      await page.goto('/pricing');
      await page
        .getByRole('button', { name: 'Start 7-day free trial' })
        .first()
        .click();
      // DEBT-414 F03: the separate renewal opt-in.
      await page.getByRole('dialog').getByRole('checkbox').check();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Start free trial', exact: true })
        .click();
      await completeNoCardTrialCheckout(page);
      await expect(page).toHaveURL(/\/app\//, { timeout: 30_000 });

      const trial = await readE2ELocalSubscription();
      const stripeTrial = await readE2EStripeSubscription(trial.id);
      expect(stripeTrial).toMatchObject({ status: 'trialing', cancelAt: null });
      const startedAt = Math.floor(Date.now() / 1000) - 1;

      await openPortal(page);
      // DEBT-414 F05: a trial's first card comes only through the add-card
      // flow that records consent, never the portal: neither the Wallet nor
      // the plan's page offers one.
      await expectWalletCardChange(page, false);
      await openPlan(page);
      await expectPlanCardChange(page, false);
      await cancelFromBilling(page, trial, stripeTrial);

      await expect
        .poll(async () => (await readE2EStripeSubscription(trial.id)).cancelAt)
        .toBe(stripeTrial.currentPeriodEnd);
      expect(await readE2EStripeSubscription(trial.id)).toMatchObject({
        status: 'trialing',
        currentPeriodEnd: stripeTrial.currentPeriodEnd,
      });
      await syncCancellationToApp(page, trial.id, startedAt);
      await expectStoredCancellation(true);
      expect(await readE2ELocalSubscription()).toMatchObject({
        status: 'trialing',
        currentPeriodEnd: trial.currentPeriodEnd,
      });
      await page.goto('/app/billing');
      // The trial banner now starts with the same words, so match exactly.
      await expect(
        page.getByText('Cancellation scheduled', { exact: true }),
      ).toBeVisible();
      // BUG-364 (DEBT-414 F22): once the trial is cancelled, neither the
      // banner nor the Billing line promises a renewal or offers a card.
      await expect(
        page.getByText(/^Cancellation scheduled\. Your access ends /),
      ).toBeVisible();
      await expect(
        page.getByText(
          'Your trial ends without a charge. To keep access after it, undo the cancellation in Stripe and then add a card, or email support@addictionboards.com.',
        ),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Add a card to keep access' }),
      ).toHaveCount(0);
      await expect(page.getByText(/renews at/i)).toHaveCount(0);
      await expectReactivationAvailable(page);
    });
  });
