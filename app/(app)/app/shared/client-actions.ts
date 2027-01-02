import * as bookmarkActions from '@/src/adapters/controllers/bookmark-actions';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import * as questionFeedbackActions from '@/src/adapters/controllers/question-feedback-actions';
import * as questionViewActions from '@/src/adapters/controllers/question-view-actions';
import * as tagActions from '@/src/adapters/controllers/tag-actions';
import * as examSubmission from './exam-submission';
import { redirectOnUnsubscribed } from './redirect-on-unsubscribed';

// BUG-365: the server actions app pages call, and submitExpiredExam, which is a
// plain request. Each leaves for Pricing when it finds no subscription;
// tests/app-client-action-imports.test.ts keeps app code from importing the
// actions directly. Each call reads its module at call time, so test spies on
// the action modules still apply. Each takes the type that the server's input
// check takes, so a page that leaves out a field the server always needs does
// not compile.

export const startPracticeSession = redirectOnUnsubscribed(
  () => practiceActions.startPracticeSession,
);
export const countAvailableQuestions = redirectOnUnsubscribed(
  () => practiceActions.countAvailableQuestions,
);
export const countAvailableQuestionsByStatus = redirectOnUnsubscribed(
  () => practiceActions.countAvailableQuestionsByStatus,
);
export const getIncompletePracticeSession = redirectOnUnsubscribed(
  () => practiceActions.getIncompletePracticeSession,
);
export const getCompletedSessionQuestionsWithFeedback = redirectOnUnsubscribed(
  () => practiceActions.getCompletedSessionQuestionsWithFeedback,
);
export const endPracticeSession = redirectOnUnsubscribed(
  () => practiceActions.endPracticeSession,
);
export const discardPracticeSession = redirectOnUnsubscribed(
  () => practiceActions.discardPracticeSession,
);
export const finalizeExamAnswers = redirectOnUnsubscribed(
  () => practiceActions.finalizeExamAnswers,
);
export const submitExpiredExam = redirectOnUnsubscribed(
  () => examSubmission.submitExpiredExam,
);
export const getPracticeSessionReview = redirectOnUnsubscribed(
  () => practiceActions.getPracticeSessionReview,
);
export const saveExamDraftAnswer = redirectOnUnsubscribed(
  () => practiceActions.saveExamDraftAnswer,
);
export const getPracticeSessionSummary = redirectOnUnsubscribed(
  () => practiceActions.getPracticeSessionSummary,
);
export const getPracticeSessionTiming = redirectOnUnsubscribed(
  () => practiceActions.getPracticeSessionTiming,
);
export const setPracticeSessionQuestionMark = redirectOnUnsubscribed(
  () => practiceActions.setPracticeSessionQuestionMark,
);

export const getNextQuestion = redirectOnUnsubscribed(
  () => questionActions.getNextQuestion,
);
export const getSessionQuestion = redirectOnUnsubscribed(
  () => questionActions.getSessionQuestion,
);
export const submitAnswer = redirectOnUnsubscribed(
  () => questionActions.submitAnswer,
);

export const setBookmark = redirectOnUnsubscribed(
  () => bookmarkActions.setBookmark,
);
export const getBookmarkQuestionIds = redirectOnUnsubscribed(
  () => bookmarkActions.getBookmarkQuestionIds,
);
export const getBookmarkStatus = redirectOnUnsubscribed(
  () => bookmarkActions.getBookmarkStatus,
);

export const rateQuestion = redirectOnUnsubscribed(
  () => questionFeedbackActions.rateQuestion,
);
export const getQuestionRating = redirectOnUnsubscribed(
  () => questionFeedbackActions.getQuestionRating,
);
export const submitQuestionReport = redirectOnUnsubscribed(
  () => questionFeedbackActions.submitQuestionReport,
);

export const getTags = redirectOnUnsubscribed(() => tagActions.getTags);

export const getQuestionBySlug = redirectOnUnsubscribed(
  () => questionViewActions.getQuestionBySlug,
);
export const getPreviousAttempt = redirectOnUnsubscribed(
  () => questionViewActions.getPreviousAttempt,
);
