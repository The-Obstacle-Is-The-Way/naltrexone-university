import '@/app/globals.css';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { QuestionReportDialog } from '@/components/question/question-report-dialog';
import { createQuestionReportControls } from '@/components/question/question-report-test-helpers';

const COMMON_SCREENS = [
  { screen: 'an iPhone 12 to 15 in Safari', width: 390, height: 664 },
  { screen: 'an iPhone SE in Safari', width: 375, height: 553 },
  { screen: 'a small laptop', width: 1366, height: 650 },
];

function openForm(report: Parameters<typeof createQuestionReportControls>[0]) {
  return render(
    <QuestionReportDialog
      report={createQuestionReportControls({ isOpen: true, ...report })}
    />,
  );
}

test.each(COMMON_SCREENS)(
  'opens at its top, with both buttons in view, on $screen',
  async ({ width, height }) => {
    await page.viewport(width, height);
    const screen = await openForm({});

    for (const part of [
      screen.getByRole('heading', { name: 'Give feedback' }),
      screen.getByRole('button', { name: 'Submit feedback' }),
      screen.getByRole('button', { name: 'Cancel' }),
    ])
      await expect.element(part).toBeInViewport({ ratio: 1 });
  },
);

test('shows on an iPhone that details can be added further down', async () => {
  await page.viewport(390, 664);
  const screen = await openForm({});

  await expect
    .element(screen.getByText('Add details (optional)'))
    .toBeInViewport({ ratio: 1 });
});

describe('on a small phone', () => {
  beforeEach(() => page.viewport(375, 553));

  test('comes back with the failure and the chosen reason in view', async () => {
    const screen = await openForm({ category: 'other', status: 'failed' });

    await expect
      .element(screen.getByRole('radio', { name: 'Other' }))
      .toHaveFocus();
    for (const part of [
      screen.getByText('Other'),
      screen.getByRole('alert'),
      screen.getByRole('button', { name: 'Submit feedback' }),
    ])
      await expect.element(part).toBeInViewport({ ratio: 1 });
  });

  test('says next to the button that a reason is missing', async () => {
    const screen = await openForm({});

    await screen.getByRole('button', { name: 'Submit feedback' }).click();

    await expect
      .element(screen.getByRole('radio', { name: 'Incorrect answer' }))
      .toHaveFocus();
    await expect
      .element(screen.getByRole('alert'))
      .toBeInViewport({ ratio: 1 });
  });

  test('scrolls to its title and its text field', async () => {
    const screen = await openForm({ category: 'other', status: 'failed' });

    for (const part of [
      screen.getByRole('heading', { name: 'Give feedback' }),
      screen.getByRole('textbox', { name: 'Add details (optional)' }),
    ]) {
      part.element().scrollIntoView();
      await expect.element(part).toBeInViewport({ ratio: 1 });
    }
  });
});
