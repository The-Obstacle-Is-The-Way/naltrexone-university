import Link from 'next/link';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
} from 'react';
import type { UnavailableSessionItem } from '@/app/(app)/app/practice/[sessionId]/practice-session-page-logic';
import { focusElementWithoutScroll } from '@/app/(app)/app/practice/components/focus-element-without-scroll';
import {
  PracticeView,
  type PracticeViewProps,
} from '@/app/(app)/app/practice/components/practice-view';
import {
  fireAndForget,
  logUnhandledAsyncError,
} from '@/app/(app)/app/practice/fire-and-forget';
import type { ShownAnswer } from '@/app/(app)/app/shared/shown-answer';
import { ErrorCard } from '@/components/error-card';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ROUTES } from '@/lib/routes';
import type { EndPracticeSessionOutput } from '@/src/adapters/controllers/practice-controller';
import type { GetCompletedSessionQuestionsWithFeedbackOutput } from '@/src/application/use-cases';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';
import type { GetPracticeSessionReviewOutput } from '@/src/application/use-cases/get-practice-session-review';
import type { PracticeMode } from '@/src/domain/value-objects';
import type { LoadState } from '../../practice-page-logic';
import { ExamReviewView, QuestionNavigator } from './exam-review-view';
import { renderPracticeSessionExamResults } from './practice-session-exam-results-renderer';
import { findAdjacentAvailableQuestionId } from './practice-session-question-navigation';
import { SessionSummaryView } from './session-summary-view';
import { SubmitExamButton } from './submit-exam-button';
export type PracticeSessionPageViewProps = {
  /** The learner no longer has this session. Nothing else counts then. */
  isSessionGone?: boolean | undefined;
  summary: EndPracticeSessionOutput | null;
  postExamSummary?: EndPracticeSessionOutput | null | undefined;
  examResultsSubstage?:
    | 'post_exam_review'
    | 'session_summary'
    | null
    | undefined;
  postExamReview?:
    | GetCompletedSessionQuestionsWithFeedbackOutput
    | null
    | undefined;
  postExamReviewLoadState?: LoadState | undefined;
  postExamReviewCurrentQuestionId?: string | null | undefined;
  summaryReview?: GetPracticeSessionReviewOutput | null | undefined;
  summaryReviewLoadState?: LoadState | undefined;
  review?: GetPracticeSessionReviewOutput | null | undefined;
  reviewLoadState?: LoadState | undefined;
  navigator?: GetPracticeSessionReviewOutput | null | undefined;
  navigatorLoadState?: LoadState | undefined;
  examTimer?: ReactNode | undefined;
  sessionInfo: NextQuestion['session'];
  sessionMode?: PracticeMode | null;
  loadState: LoadState;
  question: NextQuestion | null;
  /**
   * The current item when its question became unavailable since the session
   * began (ADR-022 Decision 5).
   */
  unavailableItem?: UnavailableSessionItem | null | undefined;
  selectedChoiceId: string | null;
  isAnswered: boolean;
  submitResult: ShownAnswer | null;
  isPending: boolean;
  canSubmit?: boolean | undefined;
  bookmarkStatus: 'idle' | 'loading' | 'error';
  isBookmarked: boolean;
  isMarkingForReview?: boolean | undefined;
  bookmarkMessage?: string | null | undefined;
  bookmarkMessageVersion?: number | undefined;
  questionFeedback?: PracticeViewProps['questionFeedback'];
  onEndSession: () => void;
  onRetryReview?: (() => void) | undefined;
  onRetryPostExamReview?: (() => void) | undefined;
  onRetryNavigator?: (() => void) | undefined;
  onTryAgain: () => void;
  onRetryBookmarks?: (() => void) | undefined;
  onToggleBookmark: () => void;
  onToggleMarkForReview?: (() => void) | undefined;
  onSelectChoice: PracticeViewProps['onSelectChoice'];
  onSubmit?: (() => void) | undefined;
  onNextQuestion: () => void;
  onNavigateQuestion?: ((questionId: string) => void) | undefined;
  onOpenReviewQuestion?: ((questionId: string) => void) | undefined;
  onNavigatePostExamReviewQuestion?: ((questionId: string) => void) | undefined;
  onReenterPostExamReview?: ((questionId?: string) => void) | undefined;
  onViewSummary?: (() => void) | undefined;
  onFinalizeReview?: (() => Promise<boolean | undefined>) | undefined;
};

function SessionGoneView() {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold font-heading tracking-tight text-foreground">
        Practice Session
      </h1>
      <ErrorCard>
        <div>Practice session not found</div>
        <div className="mt-4">
          <Button asChild variant="outline">
            <Link href={ROUTES.APP_DASHBOARD}>Return to dashboard</Link>
          </Button>
        </div>
      </ErrorCard>
    </div>
  );
}

export function PracticeSessionPageView(props: PracticeSessionPageViewProps) {
  const review = props.review ?? null;
  const reviewLoadState = props.reviewLoadState ?? { status: 'idle' };
  const navigator = props.navigator ?? null;
  const navigatorLoadState = props.navigatorLoadState ?? { status: 'idle' };
  // ADR-021 §3: an unavailable item has no question, but keeps its place.
  const currentQuestionId =
    props.question?.questionId ?? props.unavailableItem?.questionId ?? null;
  const questionPanelId = useId();
  const questionAreaRef = useRef<HTMLElement | null>(null);
  const shouldRestoreQuestionPanelRef = useRef(false);
  const lastQuestionIdRef = useRef<string | null>(currentQuestionId);
  const previousQuestionId = useMemo(
    () => findAdjacentAvailableQuestionId(navigator, currentQuestionId, -1),
    [currentQuestionId, navigator],
  );
  const nextQuestionId = useMemo(
    () => findAdjacentAvailableQuestionId(navigator, currentQuestionId, 1),
    [currentQuestionId, navigator],
  );
  const restoreQuestionPanel = useCallback(() => {
    const panel = questionAreaRef.current;
    if (!panel) return;

    focusElementWithoutScroll(panel);
    panel.scrollIntoView({ block: 'start' });
  }, []);
  const navigateToQuestion = useCallback(
    (questionId: string) => {
      if (!props.onNavigateQuestion) return;

      shouldRestoreQuestionPanelRef.current = true;
      props.onNavigateQuestion(questionId);
    },
    [props.onNavigateQuestion],
  );
  const onPreviousQuestion = useCallback(() => {
    if (!previousQuestionId) return;

    navigateToQuestion(previousQuestionId);
  }, [navigateToQuestion, previousQuestionId]);

  const onNextQuestionResolved = useCallback(() => {
    shouldRestoreQuestionPanelRef.current = true;

    if (nextQuestionId && props.onNavigateQuestion) {
      props.onNavigateQuestion(nextQuestionId);
      return;
    }
    props.onNextQuestion();
  }, [nextQuestionId, props.onNavigateQuestion, props.onNextQuestion]);
  const onTryAgainResolved = useCallback(() => {
    shouldRestoreQuestionPanelRef.current = true;
    props.onTryAgain();
  }, [props.onTryAgain]);
  useEffect(() => {
    if (!shouldRestoreQuestionPanelRef.current) {
      lastQuestionIdRef.current = currentQuestionId;
      return;
    }

    const questionChanged = lastQuestionIdRef.current !== currentQuestionId;
    const navigationStateVisible = props.loadState.status !== 'ready';

    lastQuestionIdRef.current = currentQuestionId;

    if (!questionChanged && !navigationStateVisible) return;

    shouldRestoreQuestionPanelRef.current = false;
    restoreQuestionPanel();
  }, [currentQuestionId, props.loadState.status, restoreQuestionPanel]);
  if (props.isSessionGone) return <SessionGoneView />;
  const examResults = renderPracticeSessionExamResults({
    summary: props.summary,
    postExamSummary: props.postExamSummary,
    examResultsSubstage: props.examResultsSubstage,
    postExamReview: props.postExamReview,
    postExamReviewLoadState: props.postExamReviewLoadState,
    postExamReviewCurrentQuestionId: props.postExamReviewCurrentQuestionId,
    summaryReview: props.summaryReview,
    summaryReviewLoadState: props.summaryReviewLoadState,
    questionPanelId,
    bookmarkStatus: props.bookmarkStatus,
    isBookmarked: props.isBookmarked,
    questionFeedback: props.questionFeedback ?? null,
    onToggleBookmark: props.onToggleBookmark,
    onRetryPostExamReview: props.onRetryPostExamReview,
    onNavigatePostExamReviewQuestion: props.onNavigatePostExamReviewQuestion,
    onReenterPostExamReview: props.onReenterPostExamReview,
    onViewSummary: props.onViewSummary,
  });
  if (examResults) return examResults;
  if (props.summary && props.summary.mode !== 'exam') {
    return (
      <SessionSummaryView
        summary={props.summary}
        review={props.summaryReview ?? null}
        reviewLoadState={props.summaryReviewLoadState ?? { status: 'idle' }}
      />
    );
  }
  if (reviewLoadState.status === 'loading' && !review) {
    return (
      <Card className="gap-0 rounded-2xl p-6 text-sm text-muted-foreground shadow-sm">
        <output aria-live="polite">Loading review...</output>
      </Card>
    );
  }
  // A failed jump from review leaves no question carrying the session mode.
  const mode = props.sessionInfo?.mode ?? props.sessionMode;
  const onFinalizeReview =
    props.onFinalizeReview ??
    (async () => {
      props.onEndSession();
    });
  if (reviewLoadState.status === 'error' && !review) {
    return (
      <div className="space-y-4">
        <ErrorCard>{reviewLoadState.message}</ErrorCard>
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={props.onRetryReview ?? props.onEndSession}
          >
            Try again
          </Button>
          {mode === 'exam' ? (
            <SubmitExamButton
              isPending={props.isPending}
              scoredUnansweredCount={null}
              onFinalizeReview={onFinalizeReview}
            />
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                fireAndForget(onFinalizeReview(), logUnhandledAsyncError);
              }}
            >
              End session
            </Button>
          )}
        </div>
      </div>
    );
  }
  if (review) {
    return (
      <ExamReviewView
        review={review}
        isPending={props.isPending || reviewLoadState.status === 'loading'}
        submissionError={
          reviewLoadState.status === 'error' ? reviewLoadState.message : null
        }
        onOpenQuestion={props.onOpenReviewQuestion ?? (() => undefined)}
        onFinalizeReview={onFinalizeReview}
      />
    );
  }
  const title =
    mode === 'exam'
      ? 'Exam Session'
      : mode === 'tutor'
        ? 'Tutor Session'
        : 'Practice Session';
  const modeHint =
    mode === 'exam'
      ? 'Explanations shown after you submit the exam.'
      : mode === 'tutor'
        ? 'Explanations shown after each answer.'
        : undefined;
  const description = props.sessionInfo
    ? `Question ${props.sessionInfo.index + 1} of ${props.sessionInfo.total} — ${modeHint}`
    : modeHint;
  return (
    <PracticeView
      title={title}
      description={description}
      questionPanelId={questionPanelId}
      questionAreaRef={questionAreaRef}
      topContent={
        navigator && props.onNavigateQuestion ? (
          <QuestionNavigator
            review={navigator}
            currentQuestionId={currentQuestionId}
            controlledPanelId={questionPanelId}
            disabled={props.isPending || props.loadState.status === 'loading'}
            onNavigateQuestion={navigateToQuestion}
          />
        ) : navigatorLoadState.status === 'error' ? (
          <ErrorCard className="p-4">
            <div>{navigatorLoadState.message}</div>
            {props.onRetryNavigator ? (
              <div className="mt-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={props.onRetryNavigator}
                >
                  Retry navigator
                </Button>
              </div>
            ) : null}
          </ErrorCard>
        ) : undefined
      }
      sessionInfo={props.sessionInfo}
      examTimer={props.examTimer}
      loadState={props.loadState}
      question={props.question}
      unavailable={
        props.question === null && props.unavailableItem
          ? {
              availability: props.unavailableItem.availability,
              countsIfEndedNow: props.unavailableItem.countsIfEndedNow,
            }
          : null
      }
      selectedChoiceId={props.selectedChoiceId}
      isAnswered={props.isAnswered}
      submitResult={props.submitResult}
      isPending={props.isPending}
      canSubmit={props.canSubmit}
      bookmarkStatus={props.bookmarkStatus}
      isBookmarked={props.isBookmarked}
      isMarkingForReview={props.isMarkingForReview}
      bookmarkMessage={props.bookmarkMessage}
      bookmarkMessageVersion={props.bookmarkMessageVersion}
      questionFeedback={props.questionFeedback ?? null}
      endSessionLabel={mode === 'exam' ? 'Review & Submit' : 'End session'}
      onEndSession={mode ? props.onEndSession : undefined}
      onTryAgain={onTryAgainResolved}
      onRetryBookmarks={props.onRetryBookmarks}
      onToggleBookmark={props.onToggleBookmark}
      onToggleMarkForReview={props.onToggleMarkForReview}
      onSelectChoice={props.onSelectChoice}
      onSubmit={props.onSubmit}
      onNextQuestion={onNextQuestionResolved}
      onPreviousQuestion={
        props.onNavigateQuestion ? onPreviousQuestion : undefined
      }
      canNavigatePrevious={previousQuestionId !== null}
      hasPreviousQuestion={(props.sessionInfo?.index ?? 0) > 0}
      hasNextQuestion={navigator ? nextQuestionId !== null : undefined}
      // In an exam, Next goes to the question that follows, which only the
      // navigator knows. Without it, the server skips the answered ones.
      canNavigateNext={
        mode !== 'exam' ||
        navigator !== null ||
        navigatorLoadState.status === 'error'
      }
    />
  );
}
