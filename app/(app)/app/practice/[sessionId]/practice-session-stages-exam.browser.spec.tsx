import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import {
  type EventKey,
  type QuietStage,
  SECONDS_LEFT,
  testEveryPair,
  type WaitingStage,
  type WhenEnded,
  type WhenWaiting,
} from './practice-session-stages-table-test-helpers';
import {
  type OpenSession,
  offeredOnScreen,
  openSession,
  type Start,
  stageOnScreen,
} from './practice-session-stages-test-helpers';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

const first = (start?: Start) => openSession('exam', start);
async function chosen(start?: Start) {
  const exam = await first(start);
  await exam.choose();
  return exam;
}
async function second(start?: Start) {
  const exam = await chosen(start);
  await exam.press('Next');
  return exam;
}
async function review(start?: Start) {
  const exam = await second(start);
  await exam.press('Review & Submit');
  return exam;
}
async function submitting(start?: Start) {
  const exam = await review(start);
  exam.hold('finalizeExamAnswers');
  await exam.press('Submit exam', 'Confirm submit');
  return exam;
}

/** The exam runs, and a request is on its way. */
const waitingStages: Record<string, WaitingStage<EventKey>> = {
  'an answered exam opens': {
    reach: (start) =>
      first({ ...start, isAnswered: true, hold: 'getPracticeSessionReview' }),
    shows: 'loading',
    reply: ['review'],
    replyWhileAway: ['loading', 'review'],
    noReply: ['review failed', 'review failed'],
    backLater: ['loading', 'loading', 'review'],
    back: ['loading', 'loading', 'review'],
    zero: ['loading', 'review', 'review'],
    endedLook: ['loading', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    abandonedLook: ['loading', 'gone'],
    abandonedBack: ['loading', 'gone', 'gone'],
    ifDone: {
      endedLook: ['loading', 'review'],
      abandonedLook: ['loading', 'review'],
      abandonedBack: ['loading', 'loading', 'gone'],
    },
  },
  'the first question loads': {
    reach: (start) => first({ ...start, hold: 'getSessionQuestion' }),
    shows: 'loading',
    reply: ['question 1'],
    replyWhileAway: ['loading', 'question 1'],
    noReply: ['failed', 'failed'],
    backLater: ['loading', 'loading', 'question 1'],
    back: ['loading', 'loading', 'question 1'],
    zero: ['loading', 'summary', 'summary'],
    endedLook: ['loading', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    abandonedLook: ['loading', 'gone'],
    abandonedBack: ['loading', 'gone', 'gone'],
    ifDone: {
      zero: ['loading', 'time is up', 'summary'],
      abandonedBack: ['loading', 'loading', 'gone'],
    },
  },
  'a choice is being saved': {
    reach: async (start) => {
      const exam = await chosen(start);
      exam.hold('saveExamDraftAnswer');
      await exam.press('Next');
      return exam;
    },
    shows: 'question 1, chosen, off',
    reply: ['question 2'],
    replyWhileAway: ['question 1, chosen', 'question 1, chosen'],
    noReply: ['question 1, chosen, failed', 'question 1, chosen, failed'],
    backLater: [
      'question 1, chosen, failed',
      'question 1, chosen, failed',
      'question 1, chosen, failed',
    ],
    back: ['question 1, chosen, off', 'question 1, loading, off', 'question 2'],
    zero: ['time is up', 'time is up', 'summary'],
    endedLook: ['question 1, chosen, off', 'summary'],
    endedBack: ['summary', 'summary', 'summary'],
    abandonedLook: ['question 1, chosen, off', 'gone'],
    abandonedBack: ['gone', 'gone', 'gone'],
    ifDone: {},
  },
  'the next question loads': {
    reach: async (start) => {
      const exam = await chosen(start);
      exam.hold('getSessionQuestion');
      await exam.press('Next');
      return exam;
    },
    shows: 'question 1, loading, off',
    reply: ['question 2'],
    replyWhileAway: ['loading', 'question 2'],
    noReply: ['failed', 'failed'],
    backLater: ['loading', 'loading', 'question 2'],
    back: ['loading', 'loading', 'question 2'],
    zero: ['time is up', 'summary', 'summary'],
    endedLook: ['question 1, loading, off', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    abandonedLook: ['question 1, loading, off', 'gone'],
    abandonedBack: ['loading', 'gone', 'gone'],
    ifDone: {
      zero: ['time is up', 'time is up', 'summary'],
      abandonedBack: ['loading', 'loading', 'gone'],
    },
  },
  'the time on a question is being saved': {
    reach: async (start) => {
      const exam = await first(start);
      await exam.wait(2);
      exam.hold('saveExamDraftAnswer');
      await exam.press('Next');
      return exam;
    },
    shows: 'question 1, off',
    reply: ['question 2'],
    replyWhileAway: ['loading', 'question 1'],
    noReply: ['question 1, failed', 'question 1, failed'],
    backLater: ['loading', 'loading', 'question 1'],
    back: ['loading', 'question 1, loading, off', 'question 2'],
    zero: ['time is up', 'time is up', 'summary'],
    endedLook: ['question 1, off', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    abandonedLook: ['question 1, off', 'gone'],
    abandonedBack: ['loading', 'gone', 'gone'],
    ifDone: {
      endedBack: ['loading', 'question 1, loading, off', 'summary'],
      abandonedBack: ['loading', 'question 1, loading, off', 'gone'],
    },
  },
  'a mark is being saved': {
    reach: async (start) => {
      const exam = await chosen(start);
      exam.hold('setPracticeSessionQuestionMark');
      await exam.press('Mark for review');
      return exam;
    },
    shows: 'question 1, chosen',
    reply: ['question 1, chosen, marked'],
    replyWhileAway: [
      'question 1, chosen, marked',
      'question 1, chosen, marked',
    ],
    noReply: ['question 1, chosen, failed', 'question 1, chosen, failed'],
    backLater: [
      'question 1, chosen, failed',
      'question 1, chosen, failed',
      'question 1, chosen, marked, failed',
    ],
    back: [
      'question 1, chosen',
      'question 1, chosen, marked',
      'question 1, chosen, marked',
    ],
    zero: ['time is up', 'time is up', 'summary'],
    endedLook: ['question 1, chosen', 'summary'],
    endedBack: ['summary', 'summary', 'summary'],
    abandonedLook: ['question 1, chosen', 'gone'],
    abandonedBack: ['gone', 'gone', 'gone'],
    ifDone: { zero: ['time is up', 'summary', 'summary'] },
  },
  'a mark is being saved on a question without a choice': {
    reach: async (start) => {
      const exam = await first(start);
      exam.hold('setPracticeSessionQuestionMark');
      await exam.press('Mark for review');
      return exam;
    },
    shows: 'question 1',
    reply: ['question 1, marked'],
    replyWhileAway: ['loading', 'question 1, marked'],
    noReply: ['question 1, failed', 'question 1, failed'],
    backLater: ['loading', 'loading', 'question 1, marked'],
    back: ['loading', 'loading', 'question 1, marked'],
    zero: ['time is up', 'time is up', 'summary'],
    endedLook: ['question 1', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    abandonedLook: ['question 1', 'gone'],
    abandonedBack: ['loading', 'gone', 'gone'],
    ifDone: {
      zero: ['time is up', 'summary', 'summary'],
      abandonedBack: ['loading', 'loading', 'gone'],
    },
  },
  'the review loads': {
    reach: async (start) => {
      const exam = await second(start);
      exam.hold('getPracticeSessionReview');
      await exam.press('Review & Submit');
      return exam;
    },
    shows: 'review loading',
    reply: ['review'],
    replyWhileAway: ['loading', 'question 2'],
    noReply: ['review failed', 'review failed'],
    backLater: ['loading', 'loading', 'question 2'],
    back: ['loading', 'loading', 'question 2'],
    zero: ['review loading', 'time is up', 'summary'],
    endedLook: ['review loading', 'summary'],
    endedBack: ['loading', 'loading', 'summary'],
    abandonedLook: ['review loading', 'gone'],
    abandonedBack: ['loading', 'gone', 'gone'],
    ifDone: { abandonedBack: ['loading', 'loading', 'gone'] },
  },
  'the exam is being submitted': {
    reach: submitting,
    shows: 'submitting',
    reply: ['answers'],
    replyWhileAway: ['submitting', 'summary'],
    noReply: ['submission failed', 'submission failed'],
    backLater: ['submission failed', 'submission failed', 'submission failed'],
    back: ['submitting', 'answers', 'answers'],
    zero: ['submitting', 'answers', 'answers'],
    endedLook: ['submitting', 'summary'],
    endedBack: ['submitting', 'summary', 'summary'],
    abandonedLook: ['submitting', 'gone'],
    abandonedBack: ['submitting', 'gone', 'gone'],
    // Another tab can no longer end the exam or abandon it then.
    ifDone: {
      endedLook: 'cannot happen',
      endedBack: 'cannot happen',
      abandonedLook: 'cannot happen',
      abandonedBack: 'cannot happen',
    },
  },
};

/** The exam runs, and nothing is on its way. */
const quietStages: Record<
  string,
  QuietStage<Exclude<EventKey, WhenWaiting>>
> = {
  // The page knows nothing of the exam yet, its clock included.
  'the first question failed': {
    reach: (start) =>
      first({ ...start, fail: questionActions.getSessionQuestion }),
    shows: 'failed',
    back: ['loading', 'question 1'],
    zero: ['failed', 'failed'],
    endedLook: ['failed'],
    endedBack: ['loading', 'summary'],
    abandonedLook: ['failed'],
    abandonedBack: ['loading', 'gone'],
  },
  'a question': {
    reach: first,
    shows: 'question 1',
    back: ['loading', 'question 1'],
    zero: ['time is up', 'summary'],
    endedLook: ['summary'],
    endedBack: ['loading', 'summary'],
    abandonedLook: ['gone'],
    abandonedBack: ['loading', 'gone'],
  },
  'a question with a choice': {
    reach: chosen,
    shows: 'question 1, chosen',
    back: ['question 1, chosen', 'question 1, chosen'],
    zero: ['time is up', 'summary'],
    endedLook: ['summary'],
    endedBack: ['summary', 'summary'],
    abandonedLook: ['gone'],
    abandonedBack: ['gone', 'gone'],
  },
  'a choice was not saved': {
    reach: async (start) => {
      const exam = await chosen(start);
      exam.failOnce(practiceActions.saveExamDraftAnswer);
      await exam.press('Next');
      return exam;
    },
    shows: 'question 1, chosen, failed',
    back: ['question 1, chosen, failed', 'question 1, chosen, failed'],
    zero: ['time is up', 'summary'],
    endedLook: ['summary'],
    endedBack: ['summary', 'summary'],
    abandonedLook: ['gone'],
    abandonedBack: ['gone', 'gone'],
  },
  'the next question failed': {
    reach: async (start) => {
      const exam = await chosen(start);
      exam.failOnce(questionActions.getSessionQuestion);
      await exam.press('Next');
      return exam;
    },
    shows: 'failed',
    back: ['loading', 'question 2'],
    zero: ['time is up', 'summary'],
    endedLook: ['summary'],
    endedBack: ['loading', 'summary'],
    abandonedLook: ['gone'],
    abandonedBack: ['loading', 'gone'],
  },
  'the review failed': {
    reach: async (start) => {
      const exam = await second(start);
      exam.failOnce(practiceActions.getPracticeSessionReview);
      await exam.press('Review & Submit');
      return exam;
    },
    shows: 'review failed',
    back: ['review loading', 'review'],
    zero: ['submitting', 'summary'],
    endedLook: ['summary'],
    endedBack: ['review loading', 'summary'],
    abandonedLook: ['gone'],
    abandonedBack: ['review loading', 'gone'],
  },
  // Here the page has no clock, and asks the server for nothing on a look.
  'the review': {
    reach: review,
    shows: 'review',
    back: ['review loading', 'review'],
    zero: ['review', 'review'],
    endedLook: ['review'],
    endedBack: ['review loading', 'summary'],
    abandonedLook: ['review'],
    abandonedBack: ['review loading', 'gone'],
  },
  'a question opened from the review': {
    reach: async (start) => {
      const exam = await review(start);
      await exam.press(/First stem/);
      return exam;
    },
    shows: 'question 1, chosen',
    back: ['loading', 'question 2'],
    zero: ['time is up', 'summary'],
    endedLook: ['summary'],
    endedBack: ['loading', 'summary'],
    abandonedLook: ['gone'],
    abandonedBack: ['loading', 'gone'],
  },
  'the submission failed': {
    reach: async (start) => {
      const exam = await review(start);
      exam.failOnce(practiceActions.finalizeExamAnswers);
      await exam.press('Submit exam', 'Confirm submit');
      return exam;
    },
    shows: 'submission failed',
    back: ['review loading', 'review'],
    zero: ['submission failed', 'submission failed'],
    endedLook: ['submission failed'],
    endedBack: ['review loading', 'summary'],
    abandonedLook: ['submission failed'],
    abandonedBack: ['review loading', 'gone'],
  },
};

/** Time is up, or the exam has ended, and a request is on its way. */
const endingStages: Record<string, WaitingStage<WhenEnded>> = {
  'the last answer is being submitted at zero': {
    reach: async (start) => {
      const exam = await chosen({ ...start, secondsLeft: SECONDS_LEFT });
      exam.hold('submitExpiredExam');
      await exam.runOutOfTime();
      return exam;
    },
    shows: 'time is up',
    reply: ['summary'],
    replyWhileAway: ['summary', 'summary'],
    // Then the page submits once more.
    noReply: ['time is up', 'summary'],
    backLater: ['time is up', 'summary', 'summary'],
    back: ['time is up', 'summary', 'summary'],
    ifDone: {},
  },
  'the exam is gone, and its submission is on its way': {
    reach: async (start) => {
      const exam = await second(start);
      exam.failOnce(practiceActions.getPracticeSessionReview);
      await exam.press('Review & Submit');
      exam.hold('getPracticeSessionTiming');
      await exam.lookAgain();
      exam.hold('finalizeExamAnswers');
      await exam.press('Submit exam', 'Confirm submit');
      await exam.abandonElsewhere();
      await exam.reply();
      return exam;
    },
    shows: 'gone',
    reply: ['gone'],
    replyWhileAway: ['loading', 'gone'],
    noReply: ['gone', 'gone'],
    backLater: ['loading', 'gone', 'gone'],
    back: ['loading', 'gone', 'gone'],
    ifDone: 'cannot happen',
  },
  'the results load': {
    reach: async (start) => {
      const exam = await second(start);
      await exam.endElsewhere();
      exam.hold('getPracticeSessionSummary');
      await exam.press('Review & Submit');
      return exam;
    },
    shows: 'loading',
    reply: ['summary'],
    replyWhileAway: ['loading', 'summary'],
    noReply: ['failed', 'failed'],
    backLater: ['loading', 'loading', 'summary'],
    back: ['loading', 'loading', 'summary'],
    ifDone: {},
  },
  'the answers load': {
    reach: async (start) => {
      const exam = await submitting(start);
      exam.hold('getCompletedSessionQuestionsWithFeedback');
      await exam.reply();
      return exam;
    },
    shows: 'review loading',
    reply: ['answers'],
    replyWhileAway: ['loading', 'summary'],
    noReply: ['answers failed', 'answers failed'],
    backLater: ['loading', 'loading', 'summary'],
    back: ['loading', 'loading', 'summary'],
    ifDone: {},
  },
};

/** The exam has ended, and nothing is on its way. */
const endedStages: Record<string, QuietStage<'back'>> = {
  'the results failed': {
    reach: async () => {
      const exam = await second();
      await exam.endElsewhere();
      exam.failOnce(practiceActions.getPracticeSessionSummary);
      await exam.press('Review & Submit');
      return exam;
    },
    shows: 'failed',
    back: ['loading', 'summary'],
  },
  'the answers': {
    reach: async () => {
      const exam = await submitting();
      await exam.reply();
      return exam;
    },
    shows: 'answers',
    back: ['loading', 'summary'],
  },
  'the answers failed': {
    reach: async () => {
      const exam = await submitting();
      exam.failOnce(practiceActions.getCompletedSessionQuestionsWithFeedback);
      await exam.reply();
      return exam;
    },
    shows: 'answers failed',
    back: ['loading', 'summary'],
  },
  'the summary': {
    reach: async () => {
      const exam = await submitting();
      await exam.reply();
      await exam.press('View Summary');
      return exam;
    },
    shows: 'summary',
    back: ['loading', 'summary'],
  },
  'the exam is gone': {
    reach: async () => {
      const exam = await chosen();
      await exam.abandonElsewhere();
      await exam.lookAgain();
      return exam;
    },
    shows: 'gone',
    back: ['loading', 'gone'],
  },
};

testEveryPair('an exam page', {
  ...waitingStages,
  ...quietStages,
  ...endingStages,
  ...endedStages,
});

it('an exam page offers to read the results again when a late save says that the exam has ended', async () => {
  const exam = await first();
  await exam.wait(2);
  exam.hold('saveExamDraftAnswer');
  await exam.press('Next');
  await exam.leave();
  // The server answers the return just before the other tab ends the exam.
  const questionArrives = exam.server.holdReply('getSessionQuestion');
  await exam.comeBack();
  await exam.endElsewhere();
  exam.failOnce(practiceActions.getPracticeSessionSummary);

  await exam.reply();
  questionArrives();
  await exam.wait(1);
  expect(exam.server.takeRefusals()).toEqual([
    { request: 'saveExamDraftAnswer', code: 'CONFLICT' },
  ]);

  expect(stageOnScreen()).toBe('failed');
  await exam.press('Try again');
  expect(stageOnScreen()).toBe('summary');
});

it('an exam page submits the choice on the screen when a mark of another question hears first that time is up', async () => {
  const exam = await second({ secondsLeft: 13 });
  await exam.press('Review & Submit', /First stem/);
  await exam.wait(1);
  exam.hold('setPracticeSessionQuestionMark');
  await exam.press('Mark for review');
  await exam.leave();
  // The page's clock is as late as these two replies.
  const questionArrives = exam.server.holdReply('getSessionQuestion');
  exam.server.holdReply('getPracticeSessionTiming');
  await exam.comeBack();
  await exam.wait(4);
  questionArrives();
  await exam.wait(1);
  await exam.choose();

  await exam.runOutOfTime();
  expect(stageOnScreen()).toBe('question 2, chosen');
  await exam.reply();
  await exam.wait(4);

  await expect.poll(stageOnScreen).toBe('summary');
  // Both choices are right, so both have arrived.
  expect(document.body.textContent).toContain('Accuracy100%');
  expect(exam.server.takeRefusals()).toEqual([
    { request: 'setPracticeSessionQuestionMark', code: 'CONFLICT' },
  ]);
});

it('an exam page shows each question its own mark', async () => {
  const exam = await first();
  await exam.press('Mark for review', 'Next');
  expect(stageOnScreen()).toBe('question 2');

  await exam.press('Review & Submit', /Second stem/);
  expect(stageOnScreen()).toBe('question 2');

  await exam.press('Review & Submit', /First stem/);
  expect(stageOnScreen()).toBe('question 1, marked');
});

it('an exam page takes a mark away that the server no longer has', async () => {
  const exam = await first();
  await exam.press('Mark for review');
  // The page keeps a question whose choice is not saved yet.
  await exam.choose();
  exam.hold('setPracticeSessionQuestionMark');
  await exam.press('Unmark review');
  await exam.leave();
  await exam.wait(9);
  exam.hold('getPracticeSessionReview');
  await exam.comeBack();

  // The page gives up on the first reply, so it learns this from the list.
  await exam.wait(7);
  expect(stageOnScreen()).toBe('question 1, chosen, marked, failed');
  await exam.reply();
  await exam.reply();

  expect(stageOnScreen()).toBe('question 1, chosen, failed');
});

it('an exam page takes no mark from a list that it asked for on an earlier visit', async () => {
  const exam = await first({
    hold: 'getPracticeSessionReview',
    isDoneAtOnce: true,
  });
  await exam.leave();
  // The list for the return has nothing to wait for.
  exam.server.holdReply('getPracticeSessionReview')();
  await exam.comeBack();
  await exam.press('Mark for review');
  expect(stageOnScreen()).toBe('question 1, marked');
  const sent = exam.server.received.length;

  await exam.reply();

  expect(stageOnScreen()).toBe('question 1, marked');
  // The mark would go, and come back with one list more.
  expect(exam.server.received).toHaveLength(sent);
});

it('an exam page says that it loads while a question opens from the review', async () => {
  const exam = await review();
  const shown = new Set<string>();
  const observer = new MutationObserver(() => shown.add(stageOnScreen()));
  observer.observe(document.body, { childList: true, subtree: true });

  await exam.press(/First stem/);
  observer.disconnect();

  expect([...shown]).toEqual(['loading', 'question 1, chosen']);
});

it.each<
  [
    string,
    () => Promise<OpenSession>,
    (exam: OpenSession) => unknown,
    request: string,
  ]
>([
  [
    'the learner looks at a question again',
    chosen,
    (exam) => exam.lookAgain(),
    'getPracticeSessionTiming',
  ],
  [
    'the learner asks for the next question',
    chosen,
    (exam) => exam.press('Next'),
    'saveExamDraftAnswer',
  ],
  [
    'the learner marks a question',
    chosen,
    (exam) => exam.press('Mark for review'),
    'setPracticeSessionQuestionMark',
  ],
  [
    'the learner opens the review',
    second,
    (exam) => exam.press('Review & Submit'),
    'getPracticeSessionReview',
  ],
  [
    'the learner comes back to the review',
    review,
    async (exam) => {
      await exam.leave();
      await exam.comeBack();
    },
    'getPracticeSessionReview',
  ],
  [
    'the learner submits the exam',
    review,
    (exam) => exam.press('Submit exam', 'Confirm submit'),
    'finalizeExamAnswers',
  ],
])(
  'an exam page offers only the way out when the exam is gone and %s',
  {
    meta: {
      ruleProof: {
        file: 'app/(app)/app/practice/[sessionId]/practice-session-stages-exam.browser.spec.tsx',
        title:
          'an exam page offers only the way out when the exam is gone and %s',
      },
    },
  },
  async (_, reach, learns, request) => {
    const exam = await reach();
    await exam.abandonElsewhere();
    await learns(exam);
    expect(exam.server.takeRefusals()).toEqual([
      { request, code: 'NOT_FOUND' },
    ]);

    expect(stageOnScreen()).toBe('gone');
    expect(offeredOnScreen()).toEqual(['Return to dashboard']);
    // The dialog that confirms a submission blocks the page while it is open.
    await page
      .getByRole('link', { name: 'Return to dashboard' })
      .click({ trial: true });
  },
);
