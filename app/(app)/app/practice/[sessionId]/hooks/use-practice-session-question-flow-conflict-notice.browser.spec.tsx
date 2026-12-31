import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { NotificationProvider } from '@/components/ui/notification-provider';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { SaveExamDraftAnswerOutput } from '@/src/adapters/controllers/practice-controller';
import {
  PracticeSessionConflictMessages,
  PracticeSessionConflictReasons,
} from '@/src/application/errors';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import type { SessionQuestionReply } from '@/src/application/use-cases/get-next-question';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import { sessionQuestionResult } from '../session-question-test-helpers';
import { usePracticeSessionQuestionFlow } from './use-practice-session-question-flow';

const fixtureSession1Id = crypto.randomUUID();
const fixtureQuestion1Id = crypto.randomUUID();
const fixtureChoice1Id = crypto.randomUUID();

function DraftSaveConflictNoticeProbe(input: {
  getSessionQuestionFn: (
    input: unknown,
  ) => Promise<ActionResult<SessionQuestionReply>>;
  submitAnswerFn: (input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>;
  saveExamDraftAnswerFn: (
    input: unknown,
  ) => Promise<ActionResult<SaveExamDraftAnswerOutput>>;
}) {
  return (
    <NotificationProvider>
      <DraftSaveConflictNoticeContent
        getSessionQuestionFn={input.getSessionQuestionFn}
        submitAnswerFn={input.submitAnswerFn}
        saveExamDraftAnswerFn={input.saveExamDraftAnswerFn}
      />
    </NotificationProvider>
  );
}

function DraftSaveConflictNoticeContent(input: {
  getSessionQuestionFn: (
    input: unknown,
  ) => Promise<ActionResult<SessionQuestionReply>>;
  submitAnswerFn: (input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>;
  saveExamDraftAnswerFn: (
    input: unknown,
  ) => Promise<ActionResult<SaveExamDraftAnswerOutput>>;
}) {
  const [saveRequested, setSaveRequested] = useState(false);
  const flow = usePracticeSessionQuestionFlow({
    sessionId: fixtureSession1Id,
    isMounted: () => true,
    getSessionQuestionFn: input.getSessionQuestionFn,
    submitAnswerFn: input.submitAnswerFn,
    saveExamDraftAnswerFn: input.saveExamDraftAnswerFn,
  });

  return (
    <>
      <output data-testid="load-state">{flow.loadState.status}</output>
      <output data-testid="selected-choice">
        {flow.selectedChoiceId ?? 'none'}
      </output>
      <button
        type="button"
        onClick={() => flow.onSelectChoice(fixtureChoice1Id, 'pointer')}
      >
        Select choice
      </button>
      <button
        type="button"
        onClick={() => {
          setSaveRequested(true);
          void flow.saveCurrentExamDraft();
        }}
      >
        Save draft
      </button>
      <output data-testid="save-requested">
        {saveRequested ? 'yes' : 'no'}
      </output>
    </>
  );
}

describe('usePracticeSessionQuestionFlow conflict notices', () => {
  it('announces a transient notice when draft save loses a state-write race', async () => {
    const getSessionQuestionFn = vi.fn<
      (input: unknown) => Promise<ActionResult<SessionQuestionReply>>
    >(async () =>
      sessionQuestionResult(
        createNextQuestion({
          questionId: fixtureQuestion1Id,
          choices: [
            {
              id: fixtureChoice1Id,
              label: 'A',
              textMd: 'Choice A',
              sortOrder: 1,
            },
          ],
          session: {
            sessionId: fixtureSession1Id,
            mode: 'exam',

            deadlineAt: '2099-05-22T12:02:24.000Z',

            remainingMs: 72_000,

            index: 0,
            total: 1,
            isMarkedForReview: false,
            draftSelectedChoiceId: null,
            draftCumulativeMs: 0,
          },
        }),
      ),
    );
    const submitAnswerFn =
      vi.fn<(input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>>();
    const saveExamDraftAnswerFn = vi
      .fn<
        (input: unknown) => Promise<ActionResult<SaveExamDraftAnswerOutput>>
      >()
      .mockResolvedValue({
        ok: false,
        error: {
          code: 'CONFLICT',
          message: PracticeSessionConflictMessages.StateChangedConcurrently,
          details: {
            reason: PracticeSessionConflictReasons.StateChangedConcurrently,
          },
        },
      } as ActionResult<SaveExamDraftAnswerOutput>);

    const screen = await render(
      <DraftSaveConflictNoticeProbe
        getSessionQuestionFn={getSessionQuestionFn}
        submitAnswerFn={submitAnswerFn}
        saveExamDraftAnswerFn={saveExamDraftAnswerFn}
      />,
    );

    await expect
      .element(screen.getByTestId('load-state'))
      .toMatchTextContent(/^ready$/);
    await screen.getByRole('button', { name: 'Select choice' }).click();
    await expect
      .element(screen.getByTestId('selected-choice'))
      .toMatchTextContent(fixtureChoice1Id);

    await screen.getByRole('button', { name: 'Save draft' }).click();

    await expect
      .element(screen.getByTestId('save-requested'))
      .toMatchTextContent(/^yes$/);
    await expect
      .element(screen.getByTestId('load-state'))
      .toMatchTextContent(/^ready$/);
    await expect
      .element(screen.getByTestId('app-toast'))
      .toHaveAttribute('role', 'status');
    await expect
      .element(screen.getByTestId('app-toast'))
      .toMatchTextContent(/changed in another tab/i);
  });
});
