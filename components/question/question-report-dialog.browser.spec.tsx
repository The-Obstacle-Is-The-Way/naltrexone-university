import { expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { QuestionReportDialog } from '@/components/question/question-report-dialog';
import {
  type QuestionReportSubmitInput,
  useQuestionReport,
} from '@/components/question/use-question-report';
import { NotificationProvider } from '@/components/ui/notification-provider';
import { createDeferred } from '@/tests/test-helpers/create-deferred';

const REPORT_SUCCESS_MESSAGE = 'Thanks — our editors will take a look.';
const REPORT_FAILURE_MESSAGE =
  "Couldn't send your feedback. Check your connection.";

type SubmitReport = (input: QuestionReportSubmitInput) => Promise<boolean>;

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

test('says nothing about a reply on a hidden page, and can send the report again', async () => {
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

  await expect.element(submit).toBeEnabled();
  await expect.element(details).toHaveValue('Needs a clearer stem.');

  isVisible = true;
  await submit.click();
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
  expect(screen.getByTestId('app-toast').elements()).toHaveLength(1);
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

test('stale success cannot close or reset a newer report submission', async () => {
  const firstSubmission = createDeferred<boolean>();
  const secondSubmission = createDeferred<boolean>();
  const submitReport = vi
    .fn()
    .mockReturnValueOnce(firstSubmission.promise)
    .mockReturnValueOnce(secondSubmission.promise);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });

  await trigger.click();
  await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
  await screen
    .getByRole('textbox', { name: 'Add details (optional)' })
    .fill('Report A');
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(1);

  await userEvent.keyboard('{Escape}');
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();

  await trigger.click();
  await screen.getByRole('radio', { name: 'Other' }).click();
  await screen
    .getByRole('textbox', { name: 'Add details (optional)' })
    .fill('Report B must survive');
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(2);

  firstSubmission.resolve(true);
  await firstSubmission.promise;

  await expect.element(screen.getByRole('dialog')).toBeVisible();
  await expect
    .element(screen.getByRole('radio', { name: 'Other' }))
    .toBeChecked();
  await expect
    .element(screen.getByRole('textbox', { name: 'Add details (optional)' }))
    .toHaveValue('Report B must survive');
  await expect
    .element(screen.getByRole('button', { name: 'Submit feedback' }))
    .toBeDisabled();
  await expect
    .element(screen.getByText(REPORT_SUCCESS_MESSAGE))
    .not.toBeInTheDocument();

  secondSubmission.resolve(true);
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
});

test('closing the dialog alone supersedes its in-flight submission', async () => {
  const firstSubmission = createDeferred<boolean>();
  const secondSubmission = createDeferred<boolean>();
  const submitReport = vi
    .fn()
    .mockReturnValueOnce(firstSubmission.promise)
    .mockReturnValueOnce(secondSubmission.promise);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });

  await trigger.click();
  await screen.getByRole('radio', { name: 'Ambiguous wording' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(1);

  await userEvent.keyboard('{Escape}');
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  firstSubmission.resolve(true);
  await firstSubmission.promise;

  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await expect
    .element(screen.getByText(REPORT_SUCCESS_MESSAGE))
    .not.toBeInTheDocument();

  await trigger.click();
  await screen.getByRole('radio', { name: 'Other' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(2);

  secondSubmission.resolve(true);
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
});

test('stale failed result cannot notify or re-enable a newer report submission', async () => {
  const firstSubmission = createDeferred<boolean>();
  const secondSubmission = createDeferred<boolean>();
  const submitReport = vi
    .fn()
    .mockReturnValueOnce(firstSubmission.promise)
    .mockReturnValueOnce(secondSubmission.promise);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });

  await trigger.click();
  await screen.getByRole('radio', { name: 'Incorrect answer' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(1);
  await userEvent.keyboard('{Escape}');
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();

  await trigger.click();
  await screen.getByRole('radio', { name: 'Other' }).click();
  await screen
    .getByRole('textbox', { name: 'Add details (optional)' })
    .fill('Current report');
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(2);

  firstSubmission.resolve(false);
  await firstSubmission.promise;

  await expect.element(screen.getByRole('dialog')).toBeVisible();
  await expect
    .element(screen.getByRole('textbox', { name: 'Add details (optional)' }))
    .toHaveValue('Current report');
  await expect
    .element(screen.getByRole('button', { name: 'Submit feedback' }))
    .toBeDisabled();
  await expect
    .element(screen.getByText(REPORT_FAILURE_MESSAGE))
    .not.toBeInTheDocument();

  secondSubmission.resolve(false);
  await expect.element(screen.getByText(REPORT_FAILURE_MESSAGE)).toBeVisible();
  await expect
    .element(screen.getByRole('button', { name: 'Submit feedback' }))
    .toBeEnabled();
});

test('stale thrown failure cannot notify or re-enable a newer report submission', async () => {
  const firstSubmission = createDeferred<boolean>();
  const secondSubmission = createDeferred<boolean>();
  const submitReport = vi
    .fn()
    .mockReturnValueOnce(firstSubmission.promise)
    .mockReturnValueOnce(secondSubmission.promise);
  const screen = await render(<DialogProbe submitReport={submitReport} />);
  const trigger = screen.getByRole('button', { name: 'Give feedback' });

  await trigger.click();
  await screen.getByRole('radio', { name: 'Outdated reference' }).click();
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(1);
  await userEvent.keyboard('{Escape}');
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();

  await trigger.click();
  await screen.getByRole('radio', { name: 'Typo or formatting' }).click();
  await screen
    .getByRole('textbox', { name: 'Add details (optional)' })
    .fill('Newer typo report');
  await screen.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(() => submitReport.mock.calls.length).toBe(2);

  const obsoleteFailure = new Error('Obsolete network failure');
  const rejectedSubmission = expect(firstSubmission.promise).rejects.toThrow(
    obsoleteFailure.message,
  );
  firstSubmission.reject(obsoleteFailure);
  await rejectedSubmission;

  await expect.element(screen.getByRole('dialog')).toBeVisible();
  await expect
    .element(screen.getByRole('textbox', { name: 'Add details (optional)' }))
    .toHaveValue('Newer typo report');
  await expect
    .element(screen.getByRole('button', { name: 'Submit feedback' }))
    .toBeDisabled();
  await expect
    .element(screen.getByText(REPORT_FAILURE_MESSAGE))
    .not.toBeInTheDocument();

  secondSubmission.resolve(true);
  await expect.element(screen.getByText(REPORT_SUCCESS_MESSAGE)).toBeVisible();
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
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
