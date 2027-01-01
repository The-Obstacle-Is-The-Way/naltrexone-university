import { useState } from 'react';
import { expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import { useQuestionFlowCore } from '@/app/(app)/app/practice/shared/use-question-flow-core';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';

const fixtureQ1Id = crypto.randomUUID();
const fixtureQ2Id = crypto.randomUUID();
const fixtureChoice1Id = crypto.randomUUID();
const fixtureChoice2Id = crypto.randomUUID();
const fixtureSession1Id = crypto.randomUUID();
const fixtureAttempt1Id = crypto.randomUUID();

function QuestionFlowCoreProbe() {
  const core = useQuestionFlowCore({ isMounted: () => true });
  const [lastSelectResult, setLastSelectResult] = useState<boolean | null>(
    null,
  );

  return (
    <>
      <div data-testid="selected-choice-id">{core.selectedChoiceId ?? ''}</div>
      <div data-testid="is-answered">{String(core.isAnswered)}</div>
      <div data-testid="has-submit-result">
        {String(core.submitResult !== null)}
      </div>
      <div data-testid="submit-result-attempt-id">
        {core.submitResult ? String(core.submitResult.attemptId) : ''}
      </div>
      <div data-testid="submit-result-is-correct">
        {core.submitResult ? String(core.submitResult.isCorrect) : ''}
      </div>
      <div data-testid="submit-result-correct-choice-id">
        {core.submitResult?.correctChoiceId ?? ''}
      </div>
      <div data-testid="submit-result-explanation-md">
        {core.submitResult?.explanationMd ?? ''}
      </div>
      <div data-testid="submit-result-reference-md">
        {core.submitResult?.referenceMd ?? ''}
      </div>
      <div data-testid="submit-result-choice-explanations-length">
        {String(core.submitResult?.choiceExplanations.length ?? 0)}
      </div>
      <div data-testid="submit-result-choice-explanations-first-label">
        {core.submitResult?.choiceExplanations[0]?.displayLabel ?? ''}
      </div>
      <div data-testid="last-select-result">
        {lastSelectResult === null ? '' : String(lastSelectResult)}
      </div>
      <button
        type="button"
        onClick={() => {
          core.setQuestion(createNextQuestion({ questionId: fixtureQ1Id }));
          core.setLoadState({ status: 'ready' });
        }}
      >
        load-no-session
      </button>
      <button
        type="button"
        onClick={() => {
          core.setQuestion(createNextQuestion({ questionId: fixtureQ2Id }));
          core.setLoadState({ status: 'ready' });
        }}
      >
        load-no-session-q2
      </button>
      <button
        type="button"
        onClick={() => {
          core.setQuestion(
            createNextQuestion({
              questionId: fixtureQ1Id,
              choices: [
                { id: fixtureChoice1Id, label: 'A', textMd: 'A', sortOrder: 1 },
                { id: fixtureChoice2Id, label: 'B', textMd: 'B', sortOrder: 2 },
              ],
              session: {
                sessionId: fixtureSession1Id,
                mode: 'tutor',

                deadlineAt: null,

                remainingMs: null,

                index: 0,
                total: 1,
                latestSelectedChoiceId: fixtureChoice2Id,
                latestIsCorrect: false,
                previousSubmission: {
                  correctChoiceId: fixtureChoice1Id,
                  explanationMd: 'Explanation',
                  referenceMd: 'Anton RF et al. JAMA. 2006;295(17):2003-2017.',
                  choiceExplanations: [
                    {
                      choiceId: fixtureChoice1Id,
                      displayLabel: 'A',
                      textMd: 'A',
                      isCorrect: true,
                      explanationMd: 'Choice 1 explainer',
                    },
                    {
                      choiceId: fixtureChoice2Id,
                      displayLabel: 'B',
                      textMd: 'B',
                      isCorrect: false,
                      explanationMd: null,
                    },
                  ],
                },
              },
            }),
          );
          core.setLoadState({ status: 'ready' });
        }}
      >
        load-with-previous-submission
      </button>
      <button
        type="button"
        onClick={() => {
          core.setQuestion(
            createNextQuestion({
              questionId: fixtureQ1Id,
              choices: [
                { id: fixtureChoice1Id, label: 'A', textMd: 'A', sortOrder: 1 },
                { id: fixtureChoice2Id, label: 'B', textMd: 'B', sortOrder: 2 },
              ],
              session: {
                sessionId: fixtureSession1Id,
                mode: 'exam',

                deadlineAt: '2099-05-22T12:02:24.000Z',

                remainingMs: 72_000,

                index: 0,
                total: 1,
                draftSelectedChoiceId: fixtureChoice2Id,
                draftCumulativeMs: 30_000,
              },
            }),
          );
          core.setLoadState({ status: 'ready' });
        }}
      >
        load-with-exam-draft
      </button>
      <button
        type="button"
        onClick={() => {
          core.setQuestion(
            createNextQuestion({
              questionId: fixtureQ1Id,
              choices: [
                { id: fixtureChoice1Id, label: 'A', textMd: 'A', sortOrder: 1 },
                { id: fixtureChoice2Id, label: 'B', textMd: 'B', sortOrder: 2 },
              ],
              session: {
                sessionId: fixtureSession1Id,
                mode: 'exam',

                deadlineAt: '2099-05-22T12:02:24.000Z',

                remainingMs: 72_000,

                index: 0,
                total: 1,
                draftSelectedChoiceId: null,
                draftCumulativeMs: 0,
              },
            }),
          );
          core.setLoadState({ status: 'ready' });
        }}
      >
        load-active-exam-no-draft
      </button>
      <button
        type="button"
        onClick={() =>
          setLastSelectResult(core.onSelectChoice(fixtureChoice1Id))
        }
      >
        select-choice-1
      </button>
      <button type="button" onClick={() => core.setIsAnswered(true)}>
        mark-answered
      </button>
      <button
        type="button"
        onClick={() =>
          core.setSubmitResult({
            attemptId: fixtureAttempt1Id,
            isCorrect: false,
            correctChoiceId: fixtureChoice1Id,
            explanationMd: 'Explanation',
            referenceMd: null,
            choiceExplanations: [],
          })
        }
      >
        set-submit-result
      </button>
      <button
        type="button"
        onClick={() => {
          // Contrived probe state: isolate the submitResult guard from the isAnswered guard.
          core.setSubmitResult({
            attemptId: fixtureAttempt1Id,
            isCorrect: false,
            correctChoiceId: fixtureChoice1Id,
            explanationMd: 'Explanation',
            referenceMd: null,
            choiceExplanations: [],
          });
          core.setIsAnswered(false);
        }}
      >
        set-result-only
      </button>
      <button
        type="button"
        onClick={() => {
          core.setSubmitResult(
            {
              attemptId: fixtureAttempt1Id,
              isCorrect: false,
              correctChoiceId: fixtureChoice1Id,
              explanationMd: 'Explanation',
              referenceMd: null,
              choiceExplanations: [],
            },
            fixtureQ1Id,
          );
        }}
      >
        set-stale-submit-result
      </button>
      <button type="button" onClick={() => core.setQuestion(null)}>
        clear-question
      </button>
      <button
        type="button"
        onClick={() => core.setLoadState({ status: 'ready' })}
      >
        set-ready
      </button>
      <button
        type="button"
        onClick={() => {
          core.onSelectChoice(fixtureChoice1Id);
          core.setLoadState({ status: 'ready' });
        }}
      >
        select-choice-1-and-same-question-ready-resync
      </button>
      <button
        type="button"
        onClick={() => core.setLoadState({ status: 'loading' })}
      >
        set-loading
      </button>
    </>
  );
}

test('clears derived selection state when the current question becomes null', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'load-no-session', exact: true })
    .click();
  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);

  await screen.getByRole('button', { name: 'mark-answered' }).click();
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('true');

  await screen.getByRole('button', { name: 'clear-question' }).click();
  await screen.getByRole('button', { name: 'set-ready' }).click();
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(/^$/);
});

test('returns true from onSelectChoice when selection changes', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'load-no-session', exact: true })
    .click();
  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();

  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);
  await expect
    .element(screen.getByTestId('last-select-result'))
    .toMatchTextContent('true');
});

test('returns false from onSelectChoice when selection is blocked', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('last-select-result'))
    .toMatchTextContent('false');

  await screen
    .getByRole('button', { name: 'load-no-session', exact: true })
    .click();
  await screen.getByRole('button', { name: 'mark-answered' }).click();
  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('last-select-result'))
    .toMatchTextContent('false');

  await screen.getByRole('button', { name: 'load-no-session-q2' }).click();
  await screen.getByRole('button', { name: 'set-result-only' }).click();
  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('true');
  await expect
    .element(screen.getByTestId('last-select-result'))
    .toMatchTextContent('false');
});

test('restores exam draft selections without locking the answer', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'load-no-session', exact: true })
    .click();
  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');

  await screen.getByRole('button', { name: 'load-no-session-q2' }).click();

  await screen.getByRole('button', { name: 'load-with-exam-draft' }).click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice2Id);
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');

  await screen
    .getByRole('button', { name: 'load-no-session', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(/^$/);
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');
});

test('preserves a newer local exam selection during same-question resync', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen.getByRole('button', { name: 'load-with-exam-draft' }).click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice2Id);

  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);

  await screen.getByRole('button', { name: 'load-with-exam-draft' }).click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('false');
});

test('preserves an unsaved exam selection on same-question ready resync', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'load-active-exam-no-draft' })
    .click();
  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);

  await screen.getByRole('button', { name: 'set-ready' }).click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');
});

test('preserves a freshly selected exam choice during same-tick ready resync', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'load-active-exam-no-draft' })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(/^$/);

  await screen
    .getByRole('button', {
      name: 'select-choice-1-and-same-question-ready-resync',
    })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('false');
});

test('resets answered state when entering loading state', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen.getByRole('button', { name: 'mark-answered' }).click();
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('true');

  await screen.getByRole('button', { name: 'set-loading' }).click();
  await expect
    .element(screen.getByTestId('is-answered'))
    .toMatchTextContent('false');
});

test('restores submitResult when previousSubmission exists in session data', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'load-with-previous-submission' })
    .click();

  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('true');
  // The server sends no attempt ID with a reopened answer. A made-up one made
  // it refuse every rating of that question (BUG-403).
  await expect
    .element(screen.getByTestId('submit-result-attempt-id'))
    .toHaveTextContent('null');
  await expect
    .element(screen.getByTestId('submit-result-is-correct'))
    .toMatchTextContent('false');
  await expect
    .element(screen.getByTestId('submit-result-correct-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);
  await expect
    .element(screen.getByTestId('submit-result-explanation-md'))
    .toMatchTextContent('Explanation');
  await expect
    .element(screen.getByTestId('submit-result-reference-md'))
    .toMatchTextContent('Anton RF et al. JAMA. 2006;295(17):2003-2017.');
  await expect
    .element(screen.getByTestId('submit-result-choice-explanations-length'))
    .toMatchTextContent('2');
  await expect
    .element(
      screen.getByTestId('submit-result-choice-explanations-first-label'),
    )
    .toMatchTextContent('A');
});

test('clears submitResult when previousSubmission is not present or question is unanswered', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen.getByRole('button', { name: 'set-submit-result' }).click();
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('true');

  await screen.getByRole('button', { name: 'load-with-exam-draft' }).click();
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('false');

  await screen
    .getByRole('button', { name: 'load-no-session', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('false');
});

test('clears submitResult when it belongs to a different question than the current question', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen.getByRole('button', { name: 'load-no-session-q2' }).click();
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('false');

  await screen.getByRole('button', { name: 'set-stale-submit-result' }).click();
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('true');

  await screen.getByRole('button', { name: 'set-ready' }).click();
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('false');
});

test('preserves the selected choice when a local submit result is resynchronized for the same question', async () => {
  const screen = await render(<QuestionFlowCoreProbe />);

  await screen
    .getByRole('button', { name: 'load-no-session', exact: true })
    .click();
  await screen
    .getByRole('button', { name: 'select-choice-1', exact: true })
    .click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);

  await screen.getByRole('button', { name: 'set-submit-result' }).click();
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('true');

  await screen.getByRole('button', { name: 'set-ready' }).click();
  await expect
    .element(screen.getByTestId('selected-choice-id'))
    .toMatchTextContent(fixtureChoice1Id);
  await expect
    .element(screen.getByTestId('has-submit-result'))
    .toMatchTextContent('true');
});
