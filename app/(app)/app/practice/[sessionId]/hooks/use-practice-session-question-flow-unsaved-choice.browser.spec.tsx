import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { renderHook } from 'vitest-browser-react';
import type { ExamDraftAnswer } from '@/app/(app)/app/practice/shared/question-flow-actions';
import { NotificationProvider } from '@/components/ui/notification-provider';
import {
  FakeAttemptRepository,
  FakePracticeSessionRepository,
  FakeQuestionRepository,
} from '@/src/application/test-helpers/fakes';
import { passthroughTransaction } from '@/src/application/test-helpers/finalize-exam-fixtures';
import { FinalizeExamAnswersUseCase } from '@/src/application/use-cases/finalize-exam-answers';
import {
  GetNextQuestionUseCase,
  type GetSessionQuestionInput,
} from '@/src/application/use-cases/get-next-question';
import {
  type SaveExamDraftAnswerInput,
  SaveExamDraftAnswerUseCase,
} from '@/src/application/use-cases/save-exam-draft-answer';
import {
  EXAM_SECONDS_PER_QUESTION,
  MS_PER_SECOND,
} from '@/src/domain/services';
import {
  createChoice,
  createPracticeSession,
  createQuestion,
} from '@/src/domain/test-helpers';
import { ok } from '@/tests/test-helpers/ok';
import { usePracticeSessionQuestionFlow } from './use-practice-session-question-flow';

const userId = crypto.randomUUID();
const sessionId = crypto.randomUUID();
const question1Id = crypto.randomUUID();
const question2Id = crypto.randomUUID();
const wrongChoiceId = crypto.randomUUID();
const correctChoiceId = crypto.randomUUID();
const otherChoiceId = crypto.randomUUID();

const EXAM_STARTED_AT_MS = Date.parse('2026-03-17T12:00:00.000Z');
const EXAM_SECONDS = 2 * EXAM_SECONDS_PER_QUESTION;

let nowMs = EXAM_STARTED_AT_MS;

function at(secondsIntoTheExam: number) {
  nowMs = EXAM_STARTED_AT_MS + secondsIntoTheExam * MS_PER_SECOND;
}

// One exam behind both tabs: the real use cases over the maintained fakes.
// Question 1 already holds the wrong choice.
async function createExam() {
  const now = () => new Date(nowMs);
  const questions = new FakeQuestionRepository([
    createQuestion({
      id: question1Id,
      slug: 'question-1',
      choices: [wrongChoiceId, correctChoiceId, otherChoiceId].map(
        (id, index) =>
          createChoice({
            id,
            questionId: question1Id,
            isCorrect: id === correctChoiceId,
            sortOrder: index + 1,
          }),
      ),
    }),
    createQuestion({ id: question2Id, slug: 'question-2' }),
  ]);
  const attempts = new FakeAttemptRepository();
  const sessions = new FakePracticeSessionRepository([
    createPracticeSession({
      id: sessionId,
      userId,
      mode: 'exam',
      questionIds: [question1Id, question2Id],
      startedAt: new Date(EXAM_STARTED_AT_MS),
    }),
  ]);
  const getNextQuestion = new GetNextQuestionUseCase(
    questions,
    attempts,
    sessions,
    now,
  );
  const saveDraft = new SaveExamDraftAnswerUseCase(questions, sessions, now);
  const finalize = new FinalizeExamAnswersUseCase(
    questions,
    attempts,
    sessions,
    passthroughTransaction(questions, attempts, sessions),
    now,
  );

  await saveDraft.execute({
    userId,
    sessionId,
    questionId: question1Id,
    selectedChoiceId: wrongChoiceId,
    cumulativeMs: 5 * MS_PER_SECOND,
  });

  return {
    getSessionQuestionFn: async (input: unknown) =>
      ok(
        await getNextQuestion.execute(
          {
            ...(input as GetSessionQuestionInput),
            userId,
          },
          'stage',
        ),
      ),
    saveExamDraftAnswerFn: async (input: unknown) => {
      const saved = await saveDraft.execute({
        ...(input as SaveExamDraftAnswerInput),
        userId,
      });
      return ok({
        questionId: saved.questionId,
        markedForReview: saved.markedForReview,
        latestSelectedChoiceId: saved.latestSelectedChoiceId,
        latestIsCorrect: saved.latestIsCorrect,
        latestAnsweredAt: saved.latestAnsweredAt?.toISOString() ?? null,
        draftSelectedChoiceId: saved.draftSelectedChoiceId,
        draftSavedAt: saved.draftSavedAt?.toISOString() ?? null,
        draftCumulativeMs: saved.draftCumulativeMs,
      });
    },
    finalize: (finalDraftAnswer: ExamDraftAnswer | null) =>
      finalize.execute({
        userId,
        sessionId,
        ...(finalDraftAnswer ? { finalDraftAnswer } : {}),
      }),
    savedChoice: async () => {
      const session = await sessions.findByIdAndUserId(sessionId, userId);
      return session?.questionStates.find(
        (state) => state.questionId === question1Id,
      )?.draftSelectedChoiceId;
    },
  };
}

type Exam = Awaited<ReturnType<typeof createExam>>;

async function openQuestion1(
  exam: Exam,
  saveExamDraftAnswerFn: Exam['saveExamDraftAnswerFn'] = exam.saveExamDraftAnswerFn,
) {
  const { result: tab } = await renderHook(
    () =>
      usePracticeSessionQuestionFlow({
        sessionId,
        isMounted: () => true,
        getSessionQuestionFn: exam.getSessionQuestionFn,
        submitAnswerFn: () =>
          Promise.reject(new Error('An exam never submits a single answer')),
        saveExamDraftAnswerFn,
      }),
    { wrapper: NotificationProvider },
  );
  await expect.poll(() => tab.current.loadState.status).toBe('ready');
  await expect.poll(() => tab.current.isPending).toBe(false);
  tab.current.onNavigateQuestion(question1Id);
  await expect.poll(() => tab.current.question?.questionId).toBe(question1Id);
  await expect.poll(() => tab.current.isPending).toBe(false);
  return tab;
}

type Tab = Awaited<ReturnType<typeof openQuestion1>>;

// The first choice sent is stored, but its reply never arrives.
function loseFirstChoiceReply(exam: Exam): Exam['saveExamDraftAnswerFn'] {
  let isLost = false;
  return async (input) => {
    const reply = await exam.saveExamDraftAnswerFn(input);
    const hasChoice =
      (input as SaveExamDraftAnswerInput).selectedChoiceId !== null;
    if (!hasChoice || isLost) return reply;
    isLost = true;
    throw new Error('Network unavailable');
  };
}

async function choose(tab: Tab, choiceId: string) {
  tab.current.onSelectChoice(choiceId, 'pointer');
  await expect.poll(() => tab.current.selectedChoiceId).toBe(choiceId);
}

async function leaveQuestion1(tab: Tab) {
  tab.current.onNextQuestion();
  await expect.poll(() => tab.current.question?.questionId).toBe(question2Id);
}

beforeEach(() => {
  at(0);
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('usePracticeSessionQuestionFlow with one exam open in two tabs', () => {
  it('keeps the newer choice when a tab with less time that still shows the older one moves on', async () => {
    const exam = await createExam();
    at(10);
    const changed = await openQuestion1(exam);
    at(70);
    const untouched = await openQuestion1(exam);
    expect(untouched.current.selectedChoiceId).toBe(wrongChoiceId);

    at(80);
    await choose(changed, correctChoiceId);
    await leaveQuestion1(changed);
    at(85);
    await leaveQuestion1(untouched);

    expect(await exam.savedChoice()).toBe(correctChoiceId);
    expect(page.getByTestId('app-toast').elements()).toHaveLength(0);
  });

  it('keeps the newer choice when a tab with more time that still shows the older one moves on', async () => {
    const exam = await createExam();
    at(10);
    const untouched = await openQuestion1(exam);
    at(70);
    const changed = await openQuestion1(exam);

    at(80);
    await choose(changed, correctChoiceId);
    await leaveQuestion1(changed);
    at(85);
    await leaveQuestion1(untouched);

    expect(await exam.savedChoice()).toBe(correctChoiceId);
  });

  it('keeps the newer choice when a tab that already saved its own choice saves again', async () => {
    const exam = await createExam();
    at(10);
    const saved = await openQuestion1(exam);
    const changed = await openQuestion1(exam);

    // Review & Submit saves first, and again whenever its review fails to load.
    await choose(saved, otherChoiceId);
    at(20);
    expect(await saved.current.saveCurrentExamDraft()).toEqual({ ok: true });
    expect(await exam.savedChoice()).toBe(otherChoiceId);
    at(70);
    await choose(changed, correctChoiceId);
    await leaveQuestion1(changed);
    for (const secondsIntoTheExam of [80, 90]) {
      at(secondsIntoTheExam);
      expect(await saved.current.saveCurrentExamDraft()).toEqual({ ok: true });
    }

    expect(await exam.savedChoice()).toBe(correctChoiceId);
  });

  it('grades the newer choice when time runs out in a tab that still shows the older one', async () => {
    const exam = await createExam();
    at(10);
    const untouched = await openQuestion1(exam);
    const changed = await openQuestion1(exam);

    at(70);
    await choose(changed, correctChoiceId);
    await leaveQuestion1(changed);
    at(EXAM_SECONDS + 1);
    const summary = await exam.finalize(
      untouched.current.getCurrentExamDraft(),
    );

    expect(summary.totals).toMatchObject({ answered: 1, correct: 1 });
  });

  it('announces a new choice that was not kept, stays on the question and saves it on the next try', async () => {
    const exam = await createExam();
    at(10);
    const longer = await openQuestion1(exam);
    at(70);
    const shorter = await openQuestion1(exam);

    at(80);
    await choose(longer, correctChoiceId);
    await leaveQuestion1(longer);
    at(85);
    await choose(shorter, otherChoiceId);
    shorter.current.onNextQuestion();

    await expect
      .element(page.getByTestId('app-toast'))
      .toMatchTextContent(/changed in another tab/i);
    await expect.poll(() => shorter.current.isPending).toBe(false);
    expect(shorter.current.question?.questionId).toBe(question1Id);
    expect(shorter.current.selectedChoiceId).toBe(otherChoiceId);
    expect(await exam.savedChoice()).toBe(correctChoiceId);

    await leaveQuestion1(shorter);

    expect(await exam.savedChoice()).toBe(otherChoiceId);
  });

  it('saves the choice the learner came back to here over a newer one from the other tab', async () => {
    const exam = await createExam();
    at(10);
    const returning = await openQuestion1(exam);
    at(70);
    const changed = await openQuestion1(exam);

    at(80);
    await choose(changed, correctChoiceId);
    await leaveQuestion1(changed);
    at(85);
    await choose(returning, otherChoiceId);
    await choose(returning, wrongChoiceId);
    await leaveQuestion1(returning);

    expect(await exam.savedChoice()).toBe(wrongChoiceId);
  });
});

describe('usePracticeSessionQuestionFlow when an exam save fails or is still running', () => {
  it('saves the choice the learner went back to after a stored change lost its reply', async () => {
    const exam = await createExam();
    at(10);
    const tab = await openQuestion1(exam, loseFirstChoiceReply(exam));

    at(20);
    await choose(tab, correctChoiceId);
    tab.current.onNextQuestion();
    await expect.poll(() => tab.current.loadState.status).toBe('error');
    await expect.poll(() => tab.current.isPending).toBe(false);
    expect(await exam.savedChoice()).toBe(correctChoiceId);

    at(30);
    await choose(tab, wrongChoiceId);
    await leaveQuestion1(tab);

    expect(await exam.savedChoice()).toBe(wrongChoiceId);
  });

  it('grades the choice the learner went back to when time runs out after a lost reply', async () => {
    const exam = await createExam();
    at(10);
    const tab = await openQuestion1(exam, loseFirstChoiceReply(exam));

    at(20);
    await choose(tab, correctChoiceId);
    tab.current.onNextQuestion();
    await expect.poll(() => tab.current.loadState.status).toBe('error');
    await expect.poll(() => tab.current.isPending).toBe(false);

    at(30);
    await choose(tab, wrongChoiceId);
    at(EXAM_SECONDS + 1);
    const summary = await exam.finalize(tab.current.getCurrentExamDraft());

    expect(summary.totals).toMatchObject({ answered: 1, correct: 0 });
  });

  it('still counts a choice as unsaved when it was made just after a save began', async () => {
    const exam = await createExam();
    at(10);
    const tab = await openQuestion1(exam);

    at(20);
    await choose(tab, correctChoiceId);
    const saving = tab.current.saveCurrentExamDraft();
    tab.current.onSelectChoice(otherChoiceId, 'pointer');
    expect(await saving).toEqual({ ok: true });
    await expect.poll(() => tab.current.selectedChoiceId).toBe(otherChoiceId);
    await expect.poll(() => tab.current.isPending).toBe(false);
    expect(await exam.savedChoice()).toBe(correctChoiceId);

    at(30);
    await leaveQuestion1(tab);

    expect(await exam.savedChoice()).toBe(otherChoiceId);
  });

  it('drops an unsaved choice once a load takes it off the screen', async () => {
    const exam = await createExam();
    at(10);
    const tab = await openQuestion1(exam, loseFirstChoiceReply(exam));
    at(20);
    await choose(tab, otherChoiceId);
    tab.current.onNextQuestion();
    await expect.poll(() => tab.current.loadState.status).toBe('error');
    await expect.poll(() => tab.current.isPending).toBe(false);
    tab.current.onTryAgain();
    await expect.poll(() => tab.current.question?.questionId).toBe(question2Id);

    at(30);
    const other = await openQuestion1(exam);
    await choose(other, correctChoiceId);
    at(60);
    await leaveQuestion1(other);
    tab.current.onNavigateQuestion(question1Id);
    await expect.poll(() => tab.current.question?.questionId).toBe(question1Id);
    await expect.poll(() => tab.current.isPending).toBe(false);
    at(120);
    await leaveQuestion1(tab);

    expect(await exam.savedChoice()).toBe(correctChoiceId);
  });
});
