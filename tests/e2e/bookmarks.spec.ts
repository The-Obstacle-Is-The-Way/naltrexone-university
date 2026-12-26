import { expect, type Page } from '@playwright/test';
import { ensureBookmarkExistsOnBookmarksPage } from './helpers/bookmark';
import {
  E2E_CLERK_AUTH_STATE_PATH,
  signInWithClerkPassword,
} from './helpers/clerk-auth';
import { test } from './helpers/clerk-auth-test';
import { runE2EUserStateReset } from './helpers/reset-e2e-user-state';
import { ensureSubscribed } from './helpers/subscription';

async function openThreeBookmarks(page: Page) {
  // The reset bookmarks placeholder 01. Add two other seeded questions.
  for (const slug of [
    'placeholder-02-buprenorphine-induction-timing',
    'placeholder-03-alcohol-withdrawal-firstline',
  ]) {
    await page.goto(`/app/questions/${slug}?mode=review`);
    await page.getByRole('button', { name: 'Bookmark', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Remove bookmark' }),
    ).toBeEnabled();
  }
  await page.goto('/app/bookmarks');
  await expect(
    page.getByRole('button', { name: /^Remove bookmark:/ }),
  ).toHaveCount(3);
}

async function confirmRemovalByKeyboard(page: Page) {
  const remove = page
    .getByRole('button', { name: /^Remove bookmark:/ })
    .first();
  await remove.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    dialog.getByRole('button', { name: 'Remove bookmark' }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
}

test.use({ storageState: E2E_CLERK_AUTH_STATE_PATH });

test.describe('bookmarks', () => {
  // Authenticated E2E flows include Clerk sign-in and seeded subscription setup; allow CI headroom.
  test.setTimeout(120_000);
  test.beforeEach(async () => {
    await runE2EUserStateReset();
  });

  test('navigates to review when clicking a bookmark row outside nested controls', async ({
    page,
  }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    await ensureBookmarkExistsOnBookmarksPage(page);

    const availableRow = page
      .locator('li', {
        has: page.locator('a[href*="/app/questions/"]'),
      })
      .first();
    const titleLink = availableRow
      .locator('a[href*="/app/questions/"]')
      .first();
    const href = await titleLink.getAttribute('href');

    expect(href).toBeTruthy();

    await availableRow
      .locator('div.cursor-pointer')
      .first()
      .click({
        position: { x: 4, y: 4 },
      });

    await page.waitForURL((url) => `${url.pathname}${url.search}` === href, {
      timeout: 15_000,
    });
  });

  test('announces each keyboard removal and focuses the heading through the empty list', async ({
    page,
  }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    await openThreeBookmarks(page);
    const buttons = page.getByRole('button', { name: /^Remove bookmark:/ });
    const removed = page
      .getByRole('status')
      .filter({ hasText: 'Bookmark removed.' });
    const heading = page.getByRole('heading', { level: 1, name: 'Bookmarks' });
    for (const remaining of [2, 1, 0]) {
      await confirmRemovalByKeyboard(page);
      await expect(buttons).toHaveCount(remaining);
      await expect(removed).toBeVisible();
      await expect(page).toHaveURL('/app/bookmarks');
      await expect(heading).toBeFocused();
      await expect(removed).toHaveCount(0);
      await page.keyboard.press('Tab');
      await expect(
        page.getByRole('link', { name: 'Go to Practice' }),
      ).toBeFocused();
    }
    await expect(
      page.getByText('No bookmarks yet.', { exact: true }),
    ).toBeVisible();
  });

  test('returning from a question does not replay a removal or focus the heading', async ({
    page,
  }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    await openThreeBookmarks(page);
    await confirmRemovalByKeyboard(page);
    const removed = page
      .getByRole('status')
      .filter({ hasText: 'Bookmark removed.' });
    await expect(removed).toBeVisible();
    await expect(removed).toHaveCount(0);
    await page
      .getByRole('main')
      .getByRole('listitem')
      .getByRole('link')
      .first()
      .press('Enter');
    const back = page
      .getByTestId('bottom-action-bar')
      .getByRole('link', { name: 'Back to Bookmarks' });
    await expect(back).toBeVisible();
    await back.press('Enter');
    await expect(page).toHaveURL('/app/bookmarks');
    const heading = page.getByRole('heading', { level: 1, name: 'Bookmarks' });
    await expect(heading).toBeVisible();
    await expect(heading).not.toBeFocused();
    await expect(removed).toHaveCount(0);
  });

  test('does not announce a duplicate submission of a completed removal', async ({
    page,
  }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    await openThreeBookmarks(page);
    const firstRow = page.getByRole('main').getByRole('listitem').first();
    const hidden = (name: string) => firstRow.locator(`input[name="${name}"]`);
    const originalQuestion = await hidden('questionId').inputValue();
    const originalKey = await hidden('idempotencyKey').inputValue();
    await confirmRemovalByKeyboard(page);
    const removed = page
      .getByRole('status')
      .filter({ hasText: 'Bookmark removed.' });
    await expect(removed).toBeVisible();
    await expect(removed).toHaveCount(0);

    // Replay the same form data once the first response has been consumed.
    await hidden('questionId').evaluate((el: HTMLInputElement, value) => {
      el.value = value;
    }, originalQuestion);
    await hidden('idempotencyKey').evaluate((el: HTMLInputElement, value) => {
      el.value = value;
    }, originalKey);
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === '/app/bookmarks',
    );
    await confirmRemovalByKeyboard(page);
    await (await response).finished();
    await expect(hidden('questionId')).not.toHaveValue(originalQuestion);
    await expect(page).toHaveURL('/app/bookmarks');
    await expect(
      page.getByRole('button', { name: /^Remove bookmark:/ }),
    ).toHaveCount(2);
    expect(await removed.count()).toBe(0);
    await expect(
      page.getByRole('heading', { name: 'Bookmarks' }),
    ).not.toBeFocused();
  });

  test('announces two failed attempts on the same bookmark and keeps focus in the page content', async ({
    page,
  }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    await ensureBookmarkExistsOnBookmarksPage(page);
    const key = page.locator('input[name="idempotencyKey"]');
    const originalKey = await key.inputValue();
    const failure = page
      .getByRole('alert')
      .filter({ hasText: 'Unable to remove bookmark. Please try again.' });
    for (let attempt = 0; attempt < 2; attempt++) {
      // Reuse the original key even if the router remounts the form.
      await key.evaluate((input: HTMLInputElement, value) => {
        input.value = value;
      }, originalKey);
      await page
        .locator('input[name="questionId"]')
        .evaluate((input: HTMLInputElement) => {
          input.value = 'not-a-uuid';
        });
      await confirmRemovalByKeyboard(page);
      await expect(failure).toBeVisible();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Bookmarks' }),
      ).toBeFocused();
      await expect(page).toHaveURL('/app/bookmarks');
      await expect(failure).toHaveCount(0);
    }
  });
});
