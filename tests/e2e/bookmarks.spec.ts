import { expect, type Page } from '@playwright/test';
import { ensureBookmarkExistsOnBookmarksPage } from './helpers/bookmark';
import {
  E2E_CLERK_AUTH_STATE_PATH,
  signInWithClerkPassword,
} from './helpers/clerk-auth';
import { test } from './helpers/clerk-auth-test';
import { runE2EUserStateReset } from './helpers/reset-e2e-user-state';
import { ensureSubscribed } from './helpers/subscription';

function removeButtons(page: Page) {
  return page.getByRole('button', { name: /^Remove bookmark:/ });
}

function removalStatus(page: Page) {
  return page.getByRole('status').filter({ hasText: 'Bookmark removed.' });
}

function firstRemovalField(page: Page, name: 'questionId' | 'idempotencyKey') {
  return page
    .getByRole('main')
    .getByRole('listitem')
    .first()
    .locator(`input[name="${name}"]`);
}

async function setRemovalFields(
  page: Page,
  questionId: string,
  idempotencyKey: string,
) {
  for (const name of ['questionId', 'idempotencyKey'] as const) {
    await firstRemovalField(page, name).evaluate(
      (input: HTMLInputElement, value) => {
        input.value = value;
      },
      { questionId, idempotencyKey }[name],
    );
  }
}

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
  await expect(removeButtons(page)).toHaveCount(3);
}

async function confirmRemovalByKeyboard(page: Page) {
  const remove = removeButtons(page).first();
  await remove.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    dialog.getByRole('button', { name: 'Remove bookmark' }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
}

async function failRemoval(page: Page, key: string) {
  await setRemovalFields(page, 'not-a-uuid', key);
  await confirmRemovalByKeyboard(page);
  const failure = page
    .getByRole('alert')
    .filter({ hasText: 'Unable to remove bookmark. Please try again.' });
  await expect(failure).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Bookmarks' }),
  ).toBeFocused();
  await expect(page).toHaveURL('/app/bookmarks');
  await expect(failure).toHaveCount(1);
  return failure;
}

async function openBookmarkedQuestion(page: Page) {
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
  return back;
}

test.use({ storageState: E2E_CLERK_AUTH_STATE_PATH });

test.describe('bookmarks', () => {
  // Authenticated E2E flows include Clerk sign-in and seeded subscription setup; allow CI headroom.
  test.setTimeout(120_000);
  test.beforeEach(async ({ page }) => {
    await runE2EUserStateReset();
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
  });

  test('navigates to review when clicking a bookmark row outside nested controls', async ({
    page,
  }) => {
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
    await openThreeBookmarks(page);
    const buttons = removeButtons(page);
    const removed = removalStatus(page);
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
    await openThreeBookmarks(page);
    await confirmRemovalByKeyboard(page);
    const removed = removalStatus(page);
    await expect(removed).toBeVisible();
    await expect(removed).toHaveCount(0);
    const back = await openBookmarkedQuestion(page);
    await back.press('Enter');
    await expect(page).toHaveURL('/app/bookmarks');
    const heading = page.getByRole('heading', { level: 1, name: 'Bookmarks' });
    await expect(heading).toBeVisible();
    await expect(heading).not.toBeFocused();
    await expect(removed).toHaveCount(0);
  });

  for (const via of ['link', 'browser Back']) {
    test(`returning from a question by ${via} does not restore a removal error`, async ({
      page,
    }) => {
      await ensureBookmarkExistsOnBookmarksPage(page);
      const key = await firstRemovalField(page, 'idempotencyKey').inputValue();
      const failure = await failRemoval(page, key);
      const heading = page.getByRole('heading', {
        level: 1,
        name: 'Bookmarks',
      });
      const back = await openBookmarkedQuestion(page);
      await expect(failure).toHaveCount(0);
      if (via === 'link') await back.press('Enter');
      else await page.goBack();
      await expect(page).toHaveURL('/app/bookmarks');
      await expect(heading).toBeVisible();
      await expect(heading).not.toBeFocused();
      expect(await failure.count()).toBe(0);
    });
  }

  test('does not announce a duplicate submission of a completed removal', async ({
    page,
  }) => {
    await openThreeBookmarks(page);
    const question = firstRemovalField(page, 'questionId');
    const originalQuestion = await question.inputValue();
    const originalKey = await firstRemovalField(
      page,
      'idempotencyKey',
    ).inputValue();
    await confirmRemovalByKeyboard(page);
    const removed = removalStatus(page);
    await expect(removed).toBeVisible();
    await expect(removed).toHaveCount(0);

    // Replay the same form data once the first response has been consumed.
    await setRemovalFields(page, originalQuestion, originalKey);
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === '/app/bookmarks',
    );
    await confirmRemovalByKeyboard(page);
    await (await response).finished();
    await expect(question).not.toHaveValue(originalQuestion);
    await expect(page).toHaveURL('/app/bookmarks');
    await expect(removeButtons(page)).toHaveCount(2);
    expect(await removed.count()).toBe(0);
    await expect(
      page.getByRole('heading', { name: 'Bookmarks' }),
    ).not.toBeFocused();
  });

  test('keeps each failed removal visible and announces a fresh alert on retry', async ({
    page,
  }) => {
    await ensureBookmarkExistsOnBookmarksPage(page);
    const originalKey = await firstRemovalField(
      page,
      'idempotencyKey',
    ).inputValue();
    async function expectPersistentFailure() {
      // Reuse the original key even if the router remounts the form.
      const failure = await failRemoval(page, originalKey);
      // Elapsed time is the assertion: outlast a toast, which would show this
      // text for 4.6 seconds, without replacing the page clock used by Clerk
      // during authentication.
      const beyondToastLifetimeMs = 5_500;
      await page.waitForTimeout(beyondToastLifetimeMs);
      await expect(failure).toBeVisible();
      return failure;
    }

    const failure = await expectPersistentFailure();
    const firstAlert = await failure.elementHandle();
    await expectPersistentFailure();
    // The same text on the previous alert cannot prove a new announcement.
    expect(await firstAlert.isVisible()).toBe(false);

    await openBookmarkedQuestion(page);
    await expect(failure).toHaveCount(0);
    // The second failure and the question each add one history entry.
    const backToFirstFailure = -2;
    await page.evaluate(
      (offset) => window.history.go(offset),
      backToFirstFailure,
    );
    await expect(page).toHaveURL('/app/bookmarks');
    const heading = page.getByRole('heading', { level: 1, name: 'Bookmarks' });
    await expect(heading).toBeVisible();
    await expect(heading).not.toBeFocused();
    expect(await failure.count()).toBe(0);
  });
});
