import { afterEach, expect, it, vi } from 'vitest';
import { renderHook } from 'vitest-browser-react';
import * as reportClientError from '@/lib/report-client-error';
import { err } from '@/src/adapters/controllers/action-result';
import { createNextQuestion } from '@/src/application/test-helpers/create-next-question';
import { installReportClientErrorMocks } from '@/tests/test-helpers/report-client-error-mocks';
import { sessionQuestionResult } from '../session-question-test-helpers';
import { usePracticeSessionQuestionFlow } from './use-practice-session-question-flow';

vi.mock('@/lib/report-client-error', { spy: true });
installReportClientErrorMocks(reportClientError);

const sessionId = crypto.randomUUID();
const choiceId = crypto.randomUUID();
const question = createNextQuestion({
  questionId: crypto.randomUUID(),
  choices: [{ id: choiceId, label: 'A', textMd: 'A', sortOrder: 1 }],
  session: {
    sessionId,
    mode: 'tutor',
    deadlineAt: null,
    remainingMs: null,
    index: 0,
    total: 2,
    isMarkedForReview: false,
  },
});

type Flow = ReturnType<typeof usePracticeSessionQuestionFlow>;

afterEach(() => {
  vi.restoreAllMocks();
});

it.each<[string, string, (flow: Flow) => void]>([
  ['Next', 'nextQuestion', (flow) => flow.onNextQuestion()],
  [
    'opening a question from the list',
    'navigateQuestion',
    (flow) => flow.onNavigateQuestion(question.questionId),
  ],
  [
    'an answer',
    'submitAnswer',
    (flow) => flow.onSelectChoice(choiceId, 'pointer'),
  ],
])(
  'reports an error that nobody expected after %s, and gives the buttons back',
  async (_press, action, press) => {
    const unexpected = new Error('isMounted exploded');
    let isBroken = false;
    // The hook loads its question again when one of these changes.
    const input = {
      sessionId,
      isMounted: () => {
        if (isBroken) throw unexpected;
        return true;
      },
      getSessionQuestionFn: async () => sessionQuestionResult(question),
      submitAnswerFn: async () => err('INTERNAL_ERROR', 'Internal error'),
      saveExamDraftAnswerFn: async () =>
        err('INTERNAL_ERROR', 'Internal error'),
    };
    const { result } = await renderHook(() =>
      usePracticeSessionQuestionFlow(input),
    );
    await expect.poll(() => result.current.loadState.status).toBe('ready');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    isBroken = true;
    press(result.current);

    await expect
      .poll(() => vi.mocked(reportClientError.reportClientError).mock.calls)
      .toEqual([
        [unexpected, { component: 'UsePracticeSessionQuestionFlow', action }],
      ]);
    await expect.poll(() => result.current.isPending).toBe(false);
  },
);
