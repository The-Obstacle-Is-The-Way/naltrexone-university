import { expect, type Page } from '@playwright/test';
import {
  E2E_CLERK_AUTH_STATE_PATH,
  signInWithClerkPassword,
} from './helpers/clerk-auth';
import { test } from './helpers/clerk-auth-test';
import {
  expectVerdictPillVisible,
  selectChoiceByLabel,
} from './helpers/question';
import { runE2EUserStateReset } from './helpers/reset-e2e-user-state';
import { startSession } from './helpers/session';
import { ensureSubscribed } from './helpers/subscription';

test.use({ storageState: E2E_CLERK_AUTH_STATE_PATH });

async function reopenFirstQuestion(page: Page): Promise<void> {
  const previous = page.getByRole('button', { name: 'Previous', exact: true });
  await expect(previous).toBeEnabled({ timeout: 15_000 });
  await previous.click();
  await expect(page.getByText('Question 1 of 2')).toBeVisible({
    timeout: 15_000,
  });
  await expectVerdictPillVisible(page);
}

test.describe('question feedback', () => {
  // Authenticated E2E flows include Clerk sign-in and seeded subscription setup; allow CI headroom.
  test.setTimeout(120_000);
  test.beforeEach(async () => {
    await runE2EUserStateReset();
  });

  // BUG-403 and BUG-406: the server refused both of these, while page tests
  // with a stand-in server passed.
  test('the server accepts a rating and a report on a reopened question', async ({
    page,
  }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    await startSession(page, 'tutor', 2);

    await selectChoiceByLabel(page, 'A');
    await expectVerdictPillVisible(page);
    const next = page.getByRole('button', { name: 'Next', exact: true });
    await expect(next).toBeEnabled({ timeout: 10_000 });
    await next.click();
    await expect(page.getByText('Question 2 of 2')).toBeVisible({
      timeout: 15_000,
    });
    await reopenFirstQuestion(page);

    const helpful = page.getByRole('button', {
      name: 'Mark as helpful',
      exact: true,
    });
    await helpful.click();
    await expect(page.getByText('Rating saved')).toBeVisible({
      timeout: 10_000,
    });

    await page.getByRole('button', { name: 'Give feedback' }).click();
    const form = page.getByRole('dialog');
    await form.getByText('Typo or formatting').click();
    await form.getByRole('button', { name: 'Submit feedback' }).click();
    await expect(
      page.getByText('Thanks — our editors will take a look.'),
    ).toBeVisible({ timeout: 10_000 });

    // The session opens at its first unanswered question after a reload.
    await page.reload();
    await expect(page.getByText('Question 2 of 2')).toBeVisible({
      timeout: 15_000,
    });
    await reopenFirstQuestion(page);
    await expect(helpful).toHaveAttribute('aria-pressed', 'true');
  });

  // BUG-409: Next.js keeps a page the learner leaves, and the form used to come
  // back empty.
  test('a half-written report survives Back and Forward', async ({ page }) => {
    await signInWithClerkPassword(page);
    await ensureSubscribed(page);
    await page.goto('/app/bookmarks');
    await page
      .getByRole('main')
      .getByRole('listitem')
      .getByRole('link')
      .first()
      .click();

    await page.getByRole('button', { name: 'Give feedback' }).click();
    const form = page.getByRole('dialog');
    await form.getByText('Typo or formatting').click();
    const details = form.getByRole('textbox');
    await details.fill('The stem repeats a word');
    await page.goBack();
    await expect(
      page.getByRole('heading', { name: 'Bookmarks', exact: true }),
    ).toBeVisible();
    await expect(form).toBeHidden();

    await page.goForward();
    await expect(details).toHaveValue('The stem repeats a word');
    await form.getByRole('button', { name: 'Submit feedback' }).click();
    await expect(
      page.getByText('Thanks — our editors will take a look.'),
    ).toBeVisible({ timeout: 10_000 });
  });
});
