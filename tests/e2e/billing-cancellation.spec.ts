import { expect, type Page, type TestInfo } from '@playwright/test';
import {
  E2E_CLERK_AUTH_STATE_PATH,
  signInWithClerkPassword,
} from './helpers/clerk-auth';
import { test } from './helpers/clerk-auth-test';
import {
  ensureSubscribed,
  removeE2EUserEntitlement,
  restoreE2EUserEntitlement,
} from './helpers/subscription';

test.use({ storageState: E2E_CLERK_AUTH_STATE_PATH });

async function captureBilling(page: Page, testInfo: TestInfo, name: string) {
  const width = await page.evaluate(async () => {
    await document.fonts.ready;
    return {
      scroll: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
    };
  });
  expect(width.scroll).toBe(width.viewport);
  await testInfo.attach(name, {
    body: await page.getByRole('main').screenshot(),
    contentType: 'image/png',
  });
}

// Both projects exercise the two actions, the entitlement gate and the
// persisted cutoff. Capture only Billing, without the account controls.
test(
  'scheduled cancellation states the prior US evening without horizontal overflow',
  {
    tag: '@mobile-smoke',
  },
  async ({ page }, testInfo) => {
    // Includes Clerk sign-in and the first authenticated page load.
    test.setTimeout(120_000);
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    const manage = page.getByRole('button', { name: 'Manage in Stripe' });
    const cancel = page.getByRole('button', { name: 'Cancel subscription' });
    const support = page.getByRole('link', {
      name: 'support@addictionboards.com',
      exact: true,
    });
    await page.goto('/app/billing');
    await expect(manage).toBeVisible();
    await expect(cancel).toBeVisible();
    await expect(support).toHaveAttribute(
      'href',
      'mailto:support@addictionboards.com',
    );
    await captureBilling(page, testInfo, 'billing-cancellation-actions');
    await manage.focus();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Enter');
    // The subscription read, profile check and session creation share the
    // 25-second Stripe budget. Allow time for the redirect as well.
    await expect(page).toHaveURL(/^https:\/\/billing\.stripe\.com\//, {
      timeout: 30_000,
    });

    const snapshot = await removeE2EUserEntitlement();
    try {
      await page.goto('/app/billing');
      await expect(page).toHaveURL(/\/pricing\?reason=subscription_required$/);
      const year = new Date().getUTCFullYear() + 1;
      await restoreE2EUserEntitlement({
        ...snapshot,
        status: 'active',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: new Date(Date.UTC(year, 0, 15, 3)),
      });
      await page.goto('/app/billing');
      await expect(
        page.getByRole('heading', { name: 'Billing' }),
      ).toBeVisible();
      await expect(
        page.getByText('Cancellation scheduled', { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(
          `Your subscription will cancel on January 15, ${year} at 3:00 AM UTC (January 14 at 10:00 PM EST, January 14 at 7:00 PM PST). You'll keep access until then.`,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(cancel).toHaveCount(0);
      await expect(manage).toBeVisible();
      await expect(support).toBeVisible();
      await captureBilling(page, testInfo, 'billing-cancellation-cutoff');
    } finally {
      await restoreE2EUserEntitlement(snapshot);
    }
  },
);
