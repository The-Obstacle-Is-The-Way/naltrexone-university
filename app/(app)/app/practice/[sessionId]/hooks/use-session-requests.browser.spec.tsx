import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { createUser } from '@/src/domain/test-helpers';
import {
  connectPageTo,
  createInMemoryServer,
} from '../../../shared/in-memory-server-test-helpers';
import { questionWithStem } from '../../../shared/learner-page-test-helpers';
import { PageShell } from '../../../shared/page-shell-test-helpers';
import { useSessionRequests } from './use-session-requests';

type SessionRequests = ReturnType<typeof useSessionRequests>;

const question = questionWithStem('First stem');
const questionId = question.id;
const choiceId = question.choices[0]?.id ?? '';
// The learner had this session, and the server has no trace of it any more.
const sessionId = crypto.randomUUID();
const idempotencyKey = crypto.randomUUID();

/** A request that is missing here does not compile. */
const sends: Record<keyof SessionRequests, (page: SessionRequests) => unknown> =
  {
    endPracticeSession: (page) =>
      page.endPracticeSession({ sessionId, idempotencyKey }),
    finalizeExamAnswers: (page) =>
      page.finalizeExamAnswers({ sessionId, idempotencyKey }),
    getCompletedSessionQuestionsWithFeedback: (page) =>
      page.getCompletedSessionQuestionsWithFeedback({ sessionId }),
    getPracticeSessionReview: (page) =>
      page.getPracticeSessionReview({ sessionId }),
    getPracticeSessionSummary: (page) =>
      page.getPracticeSessionSummary({ sessionId }),
    getPracticeSessionTiming: (page) =>
      page.getPracticeSessionTiming({ sessionId }),
    getSessionQuestion: (page) => page.getSessionQuestion({ sessionId }),
    saveExamDraftAnswer: (page) =>
      page.saveExamDraftAnswer({
        sessionId,
        questionId,
        selectedChoiceId: choiceId,
        cumulativeMs: 1_000,
      }),
    setPracticeSessionQuestionMark: (page) =>
      page.setPracticeSessionQuestionMark({
        sessionId,
        questionId,
        markedForReview: true,
      }),
    submitAnswer: (page) =>
      page.submitAnswer({ sessionId, questionId, choiceId, idempotencyKey }),
    submitExpiredExam: (page) =>
      page.submitExpiredExam({ sessionId, idempotencyKey }),
  };

afterEach(() => {
  vi.resetAllMocks();
});

it.each(Object.entries(sends))(
  'hears from %s that the learner no longer has the session',
  async (request, send) => {
    const server = createInMemoryServer({
      user: createUser({ id: crypto.randomUUID() }),
      questions: [question],
    });
    connectPageTo(server);
    const onSessionGone = vi.fn();
    let requests: SessionRequests | undefined;
    function Page() {
      requests = useSessionRequests(onSessionGone);
      return null;
    }
    await render(
      <PageShell>
        <Page />
      </PageShell>,
    );
    if (!requests) throw new Error('The page did not open');

    await send(requests);

    expect(server.takeRefusals()).toEqual([{ request, code: 'NOT_FOUND' }]);
    expect(onSessionGone).toHaveBeenCalledOnce();
  },
);
