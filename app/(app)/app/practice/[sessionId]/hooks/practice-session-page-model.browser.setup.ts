import { vi } from 'vitest';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import * as bookmarkActions from '@/src/adapters/controllers/bookmark-actions';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import type { FinalizeExamAnswersOutput } from '@/src/adapters/controllers/practice-controller';
import * as questionActions from '@/src/adapters/controllers/question-actions';

vi.mock('@/src/adapters/controllers/question-actions', { spy: true });
vi.mock('@/src/adapters/controllers/bookmark-actions', { spy: true });
vi.mock('@/src/adapters/controllers/practice-actions', { spy: true });

// An exam that runs out of time is submitted by a plain request, not a server
// action. Only the network is replaced, so the app's own request runs.
const examSubmissionRouteMock =
  vi.fn<(input: unknown) => Promise<ActionResult<FinalizeExamAnswersOutput>>>();
const networkFetch = globalThis.fetch;
vi.stubGlobal('fetch', async (...request: Parameters<typeof fetch>) => {
  const [url, init] = request;
  if (url !== '/api/practice/exam-submission') return networkFetch(...request);
  const result = await examSubmissionRouteMock(JSON.parse(String(init?.body)));
  // Reading a real body takes real time, which fake timers do not wait for.
  const response = new Response();
  vi.spyOn(response, 'json').mockResolvedValue(result);
  return response;
});

const practiceSessionPageModelBrowserMocks = {
  getPracticeSessionTimingMock: vi.mocked(
    practiceActions.getPracticeSessionTiming,
  ),
  getSessionQuestionMock: vi.mocked(questionActions.getSessionQuestion),
  getNextQuestionMock: vi.mocked(questionActions.getNextQuestion),
  submitAnswerMock: vi.mocked(questionActions.submitAnswer),
  getBookmarkQuestionIdsMock: vi.mocked(bookmarkActions.getBookmarkQuestionIds),
  setBookmarkMock: vi.mocked(bookmarkActions.setBookmark),
  getPracticeSessionReviewMock: vi.mocked(
    practiceActions.getPracticeSessionReview,
  ),
  getCompletedSessionQuestionsWithFeedbackMock: vi.mocked(
    practiceActions.getCompletedSessionQuestionsWithFeedback,
  ),
  getPracticeSessionSummaryMock: vi.mocked(
    practiceActions.getPracticeSessionSummary,
  ),
  endPracticeSessionMock: vi.mocked(practiceActions.endPracticeSession),
  finalizeExamAnswersMock: vi.mocked(practiceActions.finalizeExamAnswers),
  examSubmissionRouteMock,
  saveExamDraftAnswerMock: vi.mocked(practiceActions.saveExamDraftAnswer),
  setPracticeSessionQuestionMarkMock: vi.mocked(
    practiceActions.setPracticeSessionQuestionMark,
  ),
};

export function getPracticeSessionPageModelBrowserMocks() {
  return practiceSessionPageModelBrowserMocks;
}

export function resetPracticeSessionPageModelBrowserMocks() {
  for (const mock of Object.values(practiceSessionPageModelBrowserMocks)) {
    mock.mockReset();
  }
}
