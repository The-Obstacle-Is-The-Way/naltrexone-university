import { Activity } from 'react';
import { expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { type RenderResult, render } from 'vitest-browser-react';
import {
  type QuestionReportSubmitInput,
  useQuestionReport,
} from '@/components/question/hooks/use-question-report';
import { QuestionReportDialog } from '@/components/question/question-report-dialog';
import { createQuestionReportControls } from '@/components/question/question-report-test-helpers';
import { NotificationProvider } from '@/components/ui/notification-provider';
import { createDeferred } from '@/tests/test-helpers/create-deferred';

const REPORT_SUCCESS_MESSAGE = 'Thanks — our editors will take a look.';
const REPORT_FAILURE_MESSAGE =
  "Couldn't send your feedback. Check your connection and try again.";
// The learner can be writing about something else by then.
const LATE_FAILURE_MESSAGE =
  "Your earlier feedback wasn't sent. Check your connection and try again.";

// PointerEvent.button
const MAIN_BUTTON = 0;
const BACK_BUTTON = 3;
const FORWARD_BUTTON = 4;

type SubmitReport = (input: QuestionReportSubmitInput) => Promise<boolean>;
type Submission = ReturnType<typeof createDeferred<boolean>>;

const QUESTION = { questionId: crypto.randomUUID() };
const ANOTHER_QUESTION = { questionId: crypto.randomUUID() };
const always = () => true;

function DialogProbe({
  submitReport = async () => true,
  question = QUESTION,
  isMounted = always,
  isReading = false,
}: {
  submitReport?: SubmitReport;
  question?: { questionId: string } | null;
  isMounted?: () => boolean;
  /** A page takes its buttons away while it reads its question again. */
  isReading?: boolean;
}) {
  const report = useQuestionReport({
    question,
    isMounted,
    submit: (_about, input) => submitReport(input),
  });

  return (
    <NotificationProvider>
      {isReading ? (
        <div>Loading question…</div>
      ) : (
        <QuestionReportDialog report={report} />
      )}
    </NotificationProvider>
  );
}

/** A message goes by itself after a while, so count them at once. */
function messages(screen: RenderResult) {
  return screen.getByTestId('app-toast').elements();
}

/** Two frames, in which the page shows whatever a reply changed. */
function afterReply() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

test('validates category, submits selected feedback, closes, and returns focus', async () => {
  const submitReport = vi.fn().mockResolvedValue(true);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });

  await trigger.click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();

  await expect
    .element(screen.getByRole('alert'))
    .toMatchTextContent('Choose a category to send your feedback.');
  await expect
    .poll(() => document.activeElement?.getAttribute('value'))
    .toBe('incorrect_answer');

  await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
  await screen.getByRole('textbox', { name: 'Add details (optional)' }).click();
  await userEvent.keyboard(' Needs a clearer stem. ');
  await screen.getByRole('button', { name: 'Submit feedback' }).click();

  await expect.poll(() => submitReport.mock.calls.length).toBe(1);
  expect(submitReport).toHaveBeenCalledWith({
    category: 'ambiguous_wording',
    comment: 'Needs a clearer stem.',
  });
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();

  await trigger.click();
  await expect
    .element(screen.getByRole('textbox', { name: 'Add details (optional)' }))
    .toHaveValue('');
  await expect
    .element(screen.getByRole('button', { name: 'Submit feedback' }))
    .toBeEnabled();
});

test('shows a failure in the form, and clears it while the report is sent again', async () => {
  const retry = createDeferred<boolean>();
  const submitReport = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockReturnValueOnce(retry.promise);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  const form = screen.getByRole('dialog');
  await form.getByRole('radio', { name: 'Other' }).click();
  const submit = form.getByRole('button', { name: 'Submit feedback' });
  await submit.click();

  const failure = form.getByRole('alert');
  await expect.element(failure).toHaveTextContent(REPORT_FAILURE_MESSAGE);
  await expect
    .element(form)
    .toHaveAccessibleDescription(
      expect.stringContaining(REPORT_FAILURE_MESSAGE),
    );
  // The open form would cover a message outside it.
  expect(messages(screen)).toHaveLength(0);

  await submit.click();
  await expect.element(submit).toBeDisabled();
  await expect.element(failure).not.toBeInTheDocument();
  retry.resolve(false);
  await expect.element(failure).toBeVisible();
});

test('says that a report failed while its page was hidden, and keeps it in the form', async () => {
  const submission = createDeferred<boolean>();
  const submitReport = vi
    .fn()
    .mockReturnValueOnce(submission.promise)
    .mockResolvedValue(true);
  let isVisible = true;
  const screen = await render(
    <DialogProbe submitReport={submitReport} isMounted={() => isVisible} />,
  );
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
  const details = screen.getByRole('textbox', { name: /Add details/ });
  await details.fill('Needs a clearer stem.');
  const submit = screen.getByRole('button', { name: 'Submit feedback' });
  await submit.click();

  isVisible = false;
  submission.resolve(false);

  // The learner is on another page, and may not come back to this one.
  await expect
    .element(screen.getByTestId('app-toast'))
    .toHaveTextContent(LATE_FAILURE_MESSAGE);
  await expect
    .element(screen.getByRole('dialog').getByRole('alert'))
    .toHaveTextContent(REPORT_FAILURE_MESSAGE);
  await expect.element(submit).toBeEnabled();
  await expect.element(details).toHaveValue('Needs a clearer stem.');

  isVisible = true;
  await submit.click();
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
});

test('says that a report failed while its page had no form to show it in', async () => {
  const submission = createDeferred<boolean>();
  const submitReport = () => submission.promise;
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await screen.getByRole('radio', { name: 'Other' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();

  await screen.rerender(<DialogProbe submitReport={submitReport} isReading />);
  submission.resolve(false);

  // What stopped the report can stop that read too, and the form stays away.
  await expect
    .element(screen.getByTestId('app-toast'))
    .toHaveTextContent(LATE_FAILURE_MESSAGE);
});

test('cannot send a report again while the first is still being sent', async () => {
  const submission = createDeferred<boolean>();
  const submitReport = vi.fn(() => submission.promise);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
  const submit = screen.getByRole('button', { name: 'Submit feedback' });
  await submit.click();

  await screen.rerender(<DialogProbe submitReport={submitReport} isReading />);
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await screen.rerender(<DialogProbe submitReport={submitReport} />);
  await expect.element(submit).toBeDisabled();
  await expect.element(screen.getByRole('dialog')).toHaveFocus();
  submit.element().closest('form')?.requestSubmit();

  submission.resolve(true);
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  expect(submitReport).toHaveBeenCalledTimes(1);
});

test('closes without its question, and keeps what was entered for a return', async () => {
  const screen = await render(<DialogProbe />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });
  const details = screen.getByRole('textbox', { name: /Add details/ });
  await trigger.click();
  await details.fill('About the first question');

  await screen.rerender(<DialogProbe question={null} />);
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await screen.rerender(<DialogProbe question={ANOTHER_QUESTION} />);
  await trigger.click();
  await expect.element(details).toHaveValue('');
  await details.fill('About the second question');

  await screen.rerender(<DialogProbe />);
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await trigger.click();
  await expect.element(details).toHaveValue('About the first question');
});

test('names its text field while a hidden page still has its own form open', async () => {
  const details = { name: 'Add details (optional)' };
  const pages = (isSecondPage: boolean) => (
    <>
      <Activity mode={isSecondPage ? 'hidden' : 'visible'}>
        <QuestionReportDialog
          report={createQuestionReportControls({ isOpen: true })}
        />
      </Activity>
      {isSecondPage ? (
        <QuestionReportDialog
          report={createQuestionReportControls({ isOpen: true })}
        />
      ) : null}
    </>
  );
  const screen = await render(pages(false));
  await expect.element(screen.getByRole('textbox', details)).toBeVisible();

  await screen.rerender(pages(true));
  // Next keeps the page the learner left in the document, form and all.
  expect(document.querySelectorAll('textarea')).toHaveLength(2);

  await screen.getByText(details.name).last().click();
  await expect.element(screen.getByRole('textbox', details)).toHaveFocus();
});

test('comes back with the focus on the reason the learner chose', async () => {
  const screen = await render(<DialogProbe />);
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  const reason = screen.getByRole('radio', { name: 'Typo or formatting' });
  await reason.click();

  await screen.rerender(<DialogProbe isReading />);
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await screen.rerender(<DialogProbe />);

  // With the focus on another reason, Space would change theirs.
  await expect.element(reason).toHaveFocus();
  await userEvent.keyboard(' ');
  await expect.element(reason).toBeChecked();
});

test("keeps the text when a mouse's Back or Forward button is pressed beside the form", async () => {
  const screen = await render(<DialogProbe />);
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  const details = screen.getByRole('textbox', { name: /Add details/ });
  await details.fill('The stem does not say');
  const pressBesideForm = async (button: number) => {
    const beside = document.querySelector<HTMLElement>(
      '[data-slot="dialog-overlay"]',
    );
    beside?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button }),
    );
    // Only the main button makes a click.
    if (button === MAIN_BUTTON) beside?.click();
    await afterReply();
  };

  await pressBesideForm(BACK_BUTTON);
  await expect.element(details).toHaveValue('The stem does not say');
  await pressBesideForm(FORWARD_BUTTON);
  await expect.element(details).toHaveValue('The stem does not say');

  await pressBesideForm(MAIN_BUTTON);
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
});

test.each([
  // Thanks would seem to be for the report they are writing.
  { reply: 'success', wasSent: true, news: [] },
  { reply: 'failure', wasSent: false, news: [LATE_FAILURE_MESSAGE] },
])(
  'leaves the open form of another question alone on a $reply',
  async ({ wasSent, news }) => {
    const submission = createDeferred<boolean>();
    const submitReport = vi
      .fn()
      .mockReturnValueOnce(submission.promise)
      .mockResolvedValue(true);
    const screen = await render(<DialogProbe submitReport={submitReport} />);
    const trigger = screen.getByRole('button', { name: 'Give feedback' });
    await trigger.click();
    const form = screen.getByRole('dialog');
    await form.getByRole('radio', { name: 'Ambiguous wording' }).click();
    await form.getByRole('button', { name: 'Submit feedback' }).click();

    await screen.rerender(
      <DialogProbe submitReport={submitReport} question={ANOTHER_QUESTION} />,
    );
    await expect.element(form).not.toBeInTheDocument();
    await trigger.click();
    await form.getByRole('textbox').fill('About the second question');
    submission.resolve(wasSent);
    await afterReply();

    expect(messages(screen).map((message) => message.textContent)).toEqual(
      news,
    );
    expect(form.getByRole('alert').elements()).toHaveLength(0);
    await form.getByRole('radio', { name: 'Other' }).click();
    await form.getByRole('button', { name: 'Submit feedback' }).click();
    expect(submitReport).toHaveBeenLastCalledWith({
      category: 'other',
      comment: 'About the second question',
    });
    await expect
      .element(screen.getByText(REPORT_SUCCESS_MESSAGE))
      .toBeVisible();
    await expect.element(form).not.toBeInTheDocument();
  },
);

test.each([
  { reply: 'success', wasSent: true, message: REPORT_SUCCESS_MESSAGE },
  { reply: 'failure', wasSent: false, message: LATE_FAILURE_MESSAGE },
])(
  'tells a learner who is on another question about a $reply',
  async ({ wasSent, message }) => {
    const submission = createDeferred<boolean>();
    const submitReport = vi.fn(() => submission.promise);
    const screen = await render(<DialogProbe submitReport={submitReport} />);
    await screen.getByRole('button', { name: 'Give feedback' }).click();
    await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
    await screen.getByRole('button', { name: 'Submit feedback' }).click();

    await screen.rerender(
      <DialogProbe submitReport={submitReport} question={ANOTHER_QUESTION} />,
    );
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
    submission.resolve(wasSent);

    await expect
      .element(screen.getByTestId('app-toast'))
      .toHaveTextContent(message);
  },
);

/** Sends a report and closes the form with Escape before the reply. */
async function sendAndClose(screen: RenderResult) {
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
  await screen
    .getByRole('textbox', { name: /Add details/ })
    .fill('Needs a clearer stem.');
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await userEvent.keyboard('{Escape}');
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
}

test('confirms a report whose form the learner closed before the reply', async () => {
  const submission = createDeferred<boolean>();
  const screen = await render(
    <DialogProbe submitReport={() => submission.promise} />,
  );
  await sendAndClose(screen);

  submission.resolve(true);

  await expect
    .element(screen.getByTestId('app-toast'))
    .toHaveTextContent(REPORT_SUCCESS_MESSAGE);
  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await expect
    .element(screen.getByRole('textbox', { name: /Add details/ }))
    .toHaveValue('');
});

test.each([
  {
    failure: 'is refused',
    fail: (submission: Submission) => submission.resolve(false),
  },
  {
    failure: 'throws',
    fail: (submission: Submission) =>
      submission.reject(new Error('Network error')),
  },
])(
  'says that a report $failure after the learner closed its form, and keeps the text',
  async ({ fail }) => {
    const submission = createDeferred<boolean>();
    const screen = await render(
      <DialogProbe submitReport={() => submission.promise} />,
    );
    await sendAndClose(screen);

    fail(submission);

    await expect
      .element(screen.getByTestId('app-toast'))
      .toHaveTextContent(LATE_FAILURE_MESSAGE);
    await screen.getByRole('button', { name: 'Give feedback' }).click();
    const form = screen.getByRole('dialog');
    await expect
      .element(form.getByRole('alert'))
      .toHaveTextContent(REPORT_FAILURE_MESSAGE);
    await expect
      .element(form.getByRole('textbox', { name: /Add details/ }))
      .toHaveValue('Needs a clearer stem.');
  },
);

test('opens a report that is still being sent as it is, and cannot send it twice', async () => {
  const submission = createDeferred<boolean>();
  const submitReport = vi.fn(() => submission.promise);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  await sendAndClose(screen);

  await screen.getByRole('button', { name: 'Give feedback' }).click();

  const details = screen.getByRole('textbox', { name: /Add details/ });
  await expect.element(details).toHaveValue('Needs a clearer stem.');
  await expect.element(details).toBeDisabled();
  await expect
    .element(screen.getByRole('button', { name: 'Submit feedback' }))
    .toBeDisabled();
  submission.resolve(true);
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  expect(submitReport).toHaveBeenCalledTimes(1);
});

test('keeps the dialog open on submit failure and closes on Escape with focus return', async () => {
  const submitReport = vi.fn().mockResolvedValue(false);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });

  await trigger.click();
  await screen.getByRole('radio', { name: 'Other' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();

  await expect.poll(() => submitReport.mock.calls.length).toBe(1);
  await expect.element(screen.getByText(REPORT_FAILURE_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).toBeVisible();
  await expect
    .element(screen.getByRole('heading', { name: 'Give feedback' }))
    .toBeVisible();

  await userEvent.keyboard('{Escape}');

  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
});

test('cancels, resets the form, and returns focus to the trigger', async () => {
  const screen = await render(<DialogProbe />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });

  await trigger.click();
  await screen.getByRole('radio', { name: 'Other' }).click();
  await screen.getByRole('textbox', { name: 'Add details (optional)' }).click();
  await userEvent.keyboard('Temporary note');
  await screen.getByRole('button', { name: 'Cancel' }).click();

  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();

  await trigger.click();

  await expect
    .element(screen.getByRole('textbox', { name: 'Add details (optional)' }))
    .toHaveValue('');
  await expect
    .element(screen.getByRole('radio', { name: 'Other' }))
    .not.toBeChecked();

  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.element(screen.getByRole('alert')).toBeVisible();
  await screen.getByRole('button', { name: 'Cancel' }).click();
  await trigger.click();
  await expect.element(screen.getByRole('dialog')).toBeVisible();
  await expect.element(screen.getByRole('alert')).not.toBeInTheDocument();
});

test.each([{ tabs: 0 }, { tabs: 1 }, { tabs: 2 }])(
  'gives the focus back to its button when a report fails after Tab × $tabs',
  async ({ tabs }) => {
    const submission = createDeferred<boolean>();
    const screen = await render(
      <DialogProbe submitReport={() => submission.promise} />,
    );
    await screen.getByRole('button', { name: 'Give feedback' }).click();
    await screen.getByRole('radio', { name: 'Other' }).click();
    const submit = screen.getByRole('button', { name: 'Submit feedback' });
    await submit.click();
    await expect.element(submit).toBeDisabled();
    for (let pressed = 0; pressed < tabs; pressed += 1) await userEvent.tab();

    submission.resolve(false);

    await expect.element(submit).toHaveFocus();
  },
);

test('keeps the dialog open when submit throws', async () => {
  const submitReport = vi.fn().mockRejectedValue(new Error('Network down'));
  const screen = await render(<DialogProbe submitReport={submitReport} />);

  await screen.getByRole('button', { name: 'Give feedback' }).click();
  await screen.getByRole('radio', { name: 'Other' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();

  await expect.poll(() => submitReport.mock.calls.length).toBe(1);
  await expect.element(screen.getByText(REPORT_FAILURE_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).toBeVisible();
});
