import '@/app/globals.css';
import { beforeEach, describe, expect, onTestFinished, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { type RenderResult, render } from 'vitest-browser-react';
import { QuestionReportDialog } from '@/components/question/question-report-dialog';
import { createQuestionReportControls } from '@/components/question/question-report-test-helpers';

const COMMON_SCREENS = [
  { screen: 'an iPhone 12 to 15 in Safari', width: 390, height: 664 },
  { screen: 'an iPhone SE in Safari', width: 375, height: 553 },
  { screen: 'a small laptop', width: 1366, height: 650 },
];

/**
 * In view to within a pixel. Vitest shrinks the page to fit a visible browser
 * window, and the browser's rounding then gives a whole part just under 1.
 */
const WHOLE = { ratio: 0.99 };

type Report = Parameters<typeof createQuestionReportControls>[0];

function form(report: Report) {
  return <QuestionReportDialog report={createQuestionReportControls(report)} />;
}

function openForm(report: Report) {
  return render(form({ isOpen: true, ...report }));
}

/** The card of a reason. Its radio is only a point in it. */
function cardOf(screen: RenderResult, reason: string) {
  const card = screen.getByText(reason).element().closest('label');
  if (!card) throw new Error(`No card for ${reason}`);
  return card;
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
      await expect.element(part).toBeInViewport(WHOLE);
  },
);

test('shows on an iPhone that details can be added further down', async () => {
  await page.viewport(390, 664);
  const screen = await openForm({});

  await expect
    .element(screen.getByText('Add details (optional)'))
    .toBeInViewport(WHOLE);
});

test('keeps both buttons whole on a phone zoomed to 200%', async () => {
  await page.viewport(195, 332);
  const screen = await openForm({});

  for (const name of ['Cancel', 'Submit feedback'])
    await expect
      .element(screen.getByRole('button', { name }))
      .toBeInViewport(WHOLE);
});

test('Tab goes round from the last button to the chosen reason, in view', async () => {
  // An iPhone SE on its side.
  await page.viewport(667, 375);
  const screen = await openForm({ category: 'ambiguous_wording' });
  await screen.getByRole('textbox').click();
  const card = cardOf(screen, 'Ambiguous wording');
  await expect.element(card).not.toBeInViewport(WHOLE);

  for (const name of ['Cancel', 'Submit feedback']) {
    await userEvent.tab();
    await expect.element(screen.getByRole('button', { name })).toHaveFocus();
  }
  await userEvent.tab();

  await expect
    .element(screen.getByRole('radio', { name: 'Ambiguous wording' }))
    .toHaveFocus();
  await expect.element(card).toBeInViewport(WHOLE);
});

test.each([
  { from: 'its top', screen: 'a phone on its side', width: 683, height: 325 },
  { from: 'its text field', screen: 'an iPhone SE', width: 375, height: 553 },
])(
  'says next to the button that a reason is missing, and shows the first, from $from on $screen',
  async ({ from, width, height }) => {
    await page.viewport(width, height);
    const screen = await openForm({});
    if (from === 'its text field') await screen.getByRole('textbox').click();

    await screen.getByRole('button', { name: 'Submit feedback' }).click();

    await expect
      .element(screen.getByRole('radio', { name: 'Incorrect answer' }))
      .toHaveFocus();
    for (const part of [
      screen.getByRole('alert'),
      cardOf(screen, 'Incorrect answer'),
    ])
      await expect.element(part).toBeInViewport(WHOLE);
  },
);

test('asks for nothing when Submit is pressed again while the form closes', async () => {
  // The form fades out. The tests' setup switches that off.
  const fade = document.createElement('style');
  fade.textContent = `
    @keyframes fade { to { opacity: 0.5; } }
    [data-slot='dialog-content'][data-state='closed'] {
      animation: fade 60s !important;
    }`;
  document.head.append(fade);
  onTestFinished(() => fade.remove());
  const screen = await openForm({ category: 'other', status: 'sending' });
  const submit = screen.getByRole('button', { name: 'Submit feedback' });

  // A stored report leaves its form empty.
  await screen.rerender(form({ isOpen: false }));
  await expect.element(submit).toBeEnabled();
  await expect.element(submit).not.toHaveFocus();
  await submit.click();

  await expect.element(submit).toBeVisible();
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
});

describe('on a small phone', () => {
  beforeEach(() => page.viewport(375, 553));

  test.each([
    { category: 'outdated_reference', reason: 'Outdated reference' },
    { category: 'other', reason: 'Other' },
  ] as const)(
    'comes back with the failure and the chosen reason in view: $reason',
    async ({ category, reason }) => {
      const report = { category, status: 'failed' } as const;
      const screen = await render(form(report));
      // After a press, a focus that the form moves is not :focus-visible.
      await screen.getByRole('button', { name: 'Give feedback' }).click();
      await screen.rerender(form({ isOpen: true, ...report }));

      await expect
        .element(screen.getByRole('radio', { name: reason }))
        .toHaveFocus();
      for (const part of [
        cardOf(screen, reason),
        screen.getByRole('alert'),
        screen.getByRole('button', { name: 'Submit feedback' }),
      ])
        await expect.element(part).toBeInViewport(WHOLE);
    },
  );

  test('scrolls to its title and its text field', async () => {
    const screen = await openForm({ category: 'other', status: 'failed' });

    for (const part of [
      screen.getByRole('heading', { name: 'Give feedback' }),
      screen.getByRole('textbox', { name: 'Add details (optional)' }),
    ]) {
      part.element().scrollIntoView();
      await expect.element(part).toBeInViewport(WHOLE);
    }
  });
});
