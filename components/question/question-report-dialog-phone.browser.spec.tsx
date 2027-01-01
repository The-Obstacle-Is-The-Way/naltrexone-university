import '@/app/globals.css';
import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { QuestionReportDialog } from '@/components/question/question-report-dialog';
import { createQuestionReportControls } from '@/components/question/question-report-test-helpers';

// An iPhone SE in Safari, with the browser's own bars on the screen.
const SMALL_PHONE = { width: 375, height: 553 };

test('the whole form can be reached on a small phone', async () => {
  await page.viewport(SMALL_PHONE.width, SMALL_PHONE.height);
  const screen = await render(
    <QuestionReportDialog
      report={createQuestionReportControls({
        isOpen: true,
        category: 'other',
        status: 'failed',
      })}
    />,
  );
  const form = screen.getByRole('dialog');
  await expect.element(form).toBeVisible();
  // It opens at its top, which would leave the failure out of sight.
  await expect.element(form.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect
    .element(form.getByRole('button', { name: 'Submit feedback' }))
    .toHaveFocus();

  for (const part of [
    form.getByRole('heading', { name: 'Give feedback' }),
    form.getByRole('alert'),
    form.getByRole('button', { name: 'Submit feedback' }),
    form.getByRole('button', { name: 'Cancel' }),
  ]) {
    part.element().scrollIntoView();
    await expect.element(part).toBeInViewport({ ratio: 1 });
  }
});
