'use client';

// WHY large-file: this is the cohesive practice surface renderer; shallow splits would separate tightly-coupled tutor/exam/review layout branches without reducing behavior complexity.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useEffect, useId, useRef } from 'react';
import { focusElementWithoutScroll } from '@/app/(app)/app/practice/components/focus-element-without-scroll';
import { usePressGuard } from '@/app/(app)/app/practice/hooks/use-press-guard';
import type { ShownAnswer } from '@/app/(app)/app/shared/shown-answer';
import { ErrorCard } from '@/components/error-card';
import type { ChoiceSelectionOrigin } from '@/components/question/choice-selection';
import { questionAvailabilitySessionHeading } from '@/components/question/question-availability-notice';
import type { QuestionFeedbackRatingProps } from '@/components/question/question-feedback-rating';
import { QuestionRatingFooter } from '@/components/question/question-rating-footer';
import {
  QuestionReportDialog,
  type QuestionReportDialogProps,
} from '@/components/question/question-report-dialog';
import { QuestionSurfaceBody } from '@/components/question/question-surface-body';
import { QuestionUpdateNotice } from '@/components/question/question-update-notice';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useNotification } from '@/components/ui/notification-provider';
import { ROUTES } from '@/lib/routes';
import { headerActionLinkClasses } from '@/lib/shared-styles';
import { cn } from '@/lib/utils';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';
import { ungradedReason } from '@/src/domain/services';
import type { UnavailableQuestionAvailability } from '@/src/domain/value-objects';
import type { LoadState } from '../practice-page-logic';

export type PracticeViewProps = {
  title?: string | undefined;
  description?: string | undefined;
  backLink?:
    | {
        href: string;
        label: string;
      }
    | undefined;
  topContent?: React.ReactNode | undefined;
  belowHeadingContent?: React.ReactNode | undefined;
  examTimer?: ReactNode | undefined;
  sessionInfo?: NextQuestion['session'] | undefined;
  loadState: LoadState;
  question: NextQuestion | null;
  /**
   * The current session item when its question became unavailable since the
   * session began: its state, and whether it would still count if the
   * session ended now (ADR-022 Decision 5, as amended).
   */
  unavailable?:
    | {
        availability: UnavailableQuestionAvailability;
        countsIfEndedNow: boolean;
      }
    | null
    | undefined;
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
  questionFeedback?:
    | (QuestionFeedbackRatingProps & {
        report: QuestionReportDialogProps['report'];
      })
    | null
    | undefined;
  endSessionLabel?: string | undefined;
  questionPanelId?: string | undefined;
  questionAreaRef?: React.RefObject<HTMLElement | null> | undefined;
  onEndSession?: (() => void) | undefined;
  onRetryBookmarks?: (() => void) | undefined;
  onTryAgain: () => void;
  onToggleBookmark: () => void;
  onToggleMarkForReview?: (() => void) | undefined;
  onSelectChoice: (choiceId: string, origin: ChoiceSelectionOrigin) => void;
  onSubmit?: (() => void) | undefined;
  onNextQuestion: () => void;
  onPreviousQuestion?: (() => void) | undefined;
  hasPreviousQuestion?: boolean | undefined;
  canNavigatePrevious?: boolean | undefined;
  hasNextQuestion?: boolean | undefined;
  canNavigateNext?: boolean | undefined;
};

export function getBookmarkNotificationTransition(input: {
  message: string | null;
  version: number;
  bookmarkStatus: PracticeViewProps['bookmarkStatus'];
  lastKey: string | null;
}): {
  nextKey: string | null;
  notification: { message: string; tone: 'success' | 'error' } | null;
} {
  if (!input.message) {
    return { nextKey: null, notification: null };
  }

  const key = `${input.version}:${input.message}`;
  if (input.lastKey === key) {
    return { nextKey: key, notification: null };
  }

  return {
    nextKey: key,
    notification: {
      message: input.message,
      tone: input.bookmarkStatus === 'error' ? 'error' : 'success',
    },
  };
}

function hasBooleanCorrectness(
  submitResult: ShownAnswer | null,
): submitResult is ShownAnswer & { isCorrect: boolean } {
  return submitResult !== null && typeof submitResult.isCorrect === 'boolean';
}

type TutorActionBarProps = Pick<
  PracticeViewProps,
  | 'bookmarkStatus'
  | 'hasPreviousQuestion'
  | 'canNavigatePrevious'
  | 'isBookmarked'
  | 'isPending'
  | 'loadState'
  | 'onEndSession'
  | 'onNextQuestion'
  | 'onPreviousQuestion'
  | 'onSubmit'
  | 'onToggleBookmark'
  | 'questionFeedback'
  | 'submitResult'
> & {
  canSubmitSelectedChoice: boolean;
  hasNextQuestion: boolean;
};

function TutorActionBar(props: TutorActionBarProps) {
  const isActionBarDisabled =
    props.isPending || props.loadState.status === 'loading';
  const isPreviousDisabled =
    isActionBarDisabled || props.canNavigatePrevious === false;
  const hasPreviousAction = !!(
    props.onPreviousQuestion && props.hasPreviousQuestion
  );
  const hasNextAction = props.hasNextQuestion && props.submitResult !== null;
  const hasSubmitAction = !!(props.canSubmitSelectedChoice && props.onSubmit);
  const hasEndSessionAction = !!(
    !props.hasNextQuestion &&
    props.submitResult !== null &&
    props.onEndSession
  );
  const hasPrimaryActions =
    hasPreviousAction ||
    hasSubmitAction ||
    hasNextAction ||
    hasEndSessionAction;

  const navigationGroup = hasPrimaryActions ? (
    <div
      className="flex flex-wrap items-center gap-3"
      data-testid="tutor-action-primary-group"
    >
      {hasPreviousAction ? (
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          disabled={isPreviousDisabled}
          onClick={props.onPreviousQuestion}
        >
          Previous
        </Button>
      ) : null}

      {hasEndSessionAction ? (
        <Button
          type="button"
          variant="default"
          className="rounded-full"
          disabled={isActionBarDisabled}
          onClick={props.onEndSession}
        >
          End session
        </Button>
      ) : null}

      {hasSubmitAction ? (
        <Button
          type="button"
          className="rounded-full"
          disabled={isActionBarDisabled}
          onClick={props.onSubmit}
        >
          Submit
        </Button>
      ) : null}

      {hasNextAction ? (
        <Button
          type="button"
          variant="default"
          className="rounded-full"
          disabled={isActionBarDisabled}
          onClick={props.onNextQuestion}
        >
          Next
        </Button>
      ) : null}
    </div>
  ) : null;

  const secondaryGroup = hasBooleanCorrectness(props.submitResult) ? (
    <div
      className="flex flex-wrap items-center gap-3 sm:ml-auto"
      data-testid="tutor-action-secondary-group"
    >
      <Button
        type="button"
        variant="outline"
        className="rounded-full"
        aria-pressed={props.isBookmarked}
        disabled={
          props.bookmarkStatus === 'loading' ||
          props.bookmarkStatus === 'error' ||
          isActionBarDisabled
        }
        onClick={props.onToggleBookmark}
      >
        {props.isBookmarked ? 'Remove bookmark' : 'Bookmark'}
      </Button>
      {props.questionFeedback ? (
        <QuestionReportDialog
          report={props.questionFeedback.report}
          disabled={isActionBarDisabled}
        />
      ) : null}
    </div>
  ) : null;

  return (
    <>
      {navigationGroup}
      {secondaryGroup}
    </>
  );
}

type ExamActionBarProps = Pick<
  PracticeViewProps,
  | 'hasPreviousQuestion'
  | 'canNavigatePrevious'
  | 'canNavigateNext'
  | 'isPending'
  | 'loadState'
  | 'onEndSession'
  | 'onNextQuestion'
  | 'onPreviousQuestion'
> & {
  hasNextQuestion: boolean;
};

function ExamActionBar(props: ExamActionBarProps) {
  const isNavigationDisabled =
    props.isPending || props.loadState.status === 'loading';
  const isPreviousDisabled =
    isNavigationDisabled || props.canNavigatePrevious === false;
  const nextActionDescriptionId = useId();
  const onReview = props.hasNextQuestion ? undefined : props.onEndSession;
  const isNextDisabled =
    isNavigationDisabled || (!onReview && props.canNavigateNext === false);
  const navigationGroup = (
    <div
      className="flex flex-wrap items-center gap-3"
      data-testid="exam-action-primary-group"
    >
      {props.onPreviousQuestion && props.hasPreviousQuestion ? (
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          disabled={isPreviousDisabled}
          onClick={props.onPreviousQuestion}
        >
          Previous
        </Button>
      ) : null}

      {onReview ? (
        <span id={nextActionDescriptionId} className="sr-only">
          Opens review and submit.
        </span>
      ) : null}

      <Button
        type="button"
        className="rounded-full"
        disabled={isNextDisabled}
        onClick={onReview ?? props.onNextQuestion}
        aria-describedby={onReview ? nextActionDescriptionId : undefined}
      >
        {onReview ? 'Review & Submit' : 'Next'}
      </Button>
    </div>
  );

  return navigationGroup;
}

type UnavailableActionBarProps = Pick<
  PracticeViewProps,
  | 'canNavigatePrevious'
  | 'canNavigateNext'
  | 'hasNextQuestion'
  | 'hasPreviousQuestion'
  | 'isPending'
  | 'loadState'
  | 'onEndSession'
  | 'onNextQuestion'
  | 'onPreviousQuestion'
> & {
  endLabel: string;
};

// Pattern Registry F-11: an unavailable item can't be answered, so it offers
// navigation only, ending as the last question would. Without the navigator,
// Next can lead back here, so it offers both.
function UnavailableActionBar(props: UnavailableActionBarProps) {
  const isNavigationDisabled =
    props.isPending || props.loadState.status === 'loading';
  const onEndSession =
    props.hasNextQuestion === true ? undefined : props.onEndSession;
  const offersNext = props.hasNextQuestion !== false || !onEndSession;

  return (
    <div
      className="flex flex-wrap items-center gap-3"
      data-testid="unavailable-action-primary-group"
    >
      {props.onPreviousQuestion && props.hasPreviousQuestion ? (
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          disabled={isNavigationDisabled || props.canNavigatePrevious === false}
          onClick={props.onPreviousQuestion}
        >
          Previous
        </Button>
      ) : null}
      {offersNext ? (
        <Button
          type="button"
          className="rounded-full"
          disabled={isNavigationDisabled || props.canNavigateNext === false}
          onClick={props.onNextQuestion}
        >
          Next
        </Button>
      ) : null}
      {onEndSession ? (
        <Button
          type="button"
          variant={offersNext ? 'outline' : 'default'}
          className="rounded-full"
          disabled={isNavigationDisabled}
          onClick={onEndSession}
        >
          {props.endLabel}
        </Button>
      ) : null}
    </div>
  );
}

export function PracticeView(props: PracticeViewProps) {
  const { notify } = useNotification();
  const sessionInfo = props.sessionInfo ?? null;
  const isExamMode = sessionInfo?.mode === 'exam';
  const isMarkedForReview = !!sessionInfo?.isMarkedForReview;
  const title = props.title ?? 'Practice';
  const description = props.description ?? 'Answer one question at a time.';
  const titleId = useId();
  const descriptionId = useId();
  const questionPanelLabelledBy = props.description ? descriptionId : titleId;
  const endSessionLabel = props.endSessionLabel ?? 'End session';
  const backLink = props.backLink ?? {
    href: ROUTES.APP_DASHBOARD,
    label: 'Back to Dashboard',
  };
  // Until the navigator says which questions are still available, the
  // question's place in the session says whether another follows.
  const hasNextQuestion =
    props.hasNextQuestion ??
    (sessionInfo === null || sessionInfo.index < sessionInfo.total - 1);
  const unavailable =
    props.question === null && props.loadState.status === 'ready'
      ? (props.unavailable ?? null)
      : null;
  const isUnavailable = unavailable !== null;
  const isAnswerLocked = props.isAnswered || props.submitResult !== null;
  const canSubmitSelectedChoice =
    !isExamMode &&
    props.canSubmit === true &&
    !isAnswerLocked &&
    !props.isPending;
  const correctChoiceId = isExamMode
    ? null
    : (props.submitResult?.correctChoiceId ?? null);
  // ADR-022 Amendment 2026-10-05 (DEBT-498): an answer graded on a key
  // corrected since the session began won't be scored, so it is shown
  // ungraded. An item that can be answered is available (F-11).
  const ungraded = ungradedReason({
    availability: 'available',
    keyCorrected: props.question?.answerKeyChanged === true,
  });
  const feedbackResult =
    !isExamMode && hasBooleanCorrectness(props.submitResult)
      ? props.submitResult
      : null;
  const lastNotifiedBookmarkKeyRef = useRef<string | null>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const questionRef = useRef<HTMLDivElement>(null);
  const ignoresPresses = usePressGuard(props.loadState.status, questionRef);

  useEffect(() => {
    const transition = getBookmarkNotificationTransition({
      message: props.bookmarkMessage ?? null,
      version: props.bookmarkMessageVersion ?? 0,
      bookmarkStatus: props.bookmarkStatus,
      lastKey: lastNotifiedBookmarkKeyRef.current,
    });

    lastNotifiedBookmarkKeyRef.current = transition.nextKey;
    if (!transition.notification) return;

    notify(transition.notification);
  }, [
    notify,
    props.bookmarkMessage,
    props.bookmarkMessageVersion,
    props.bookmarkStatus,
  ]);

  useEffect(() => {
    if (!feedbackResult) return;
    feedbackRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // Committing removes the control that was activated (the Submit button
    // unmounts; the radios become disabled), which would drop keyboard focus
    // to <body>. Move it to the feedback the user needs to read next.
    focusElementWithoutScroll(feedbackRef.current);
  }, [feedbackResult]);

  const actionBar = props.question ? (
    <div
      className="flex flex-wrap items-center gap-3"
      data-testid="bottom-action-bar"
    >
      {isExamMode ? (
        <ExamActionBar
          canNavigatePrevious={props.canNavigatePrevious}
          canNavigateNext={props.canNavigateNext}
          hasPreviousQuestion={props.hasPreviousQuestion}
          hasNextQuestion={hasNextQuestion}
          isPending={props.isPending}
          loadState={props.loadState}
          onEndSession={props.onEndSession}
          onNextQuestion={props.onNextQuestion}
          onPreviousQuestion={props.onPreviousQuestion}
        />
      ) : (
        <TutorActionBar
          bookmarkStatus={props.bookmarkStatus}
          canNavigatePrevious={props.canNavigatePrevious}
          hasNextQuestion={hasNextQuestion}
          hasPreviousQuestion={props.hasPreviousQuestion}
          isBookmarked={props.isBookmarked}
          isPending={props.isPending}
          loadState={props.loadState}
          canSubmitSelectedChoice={canSubmitSelectedChoice}
          onNextQuestion={props.onNextQuestion}
          onPreviousQuestion={props.onPreviousQuestion}
          onSubmit={props.onSubmit}
          onEndSession={props.onEndSession}
          onToggleBookmark={props.onToggleBookmark}
          questionFeedback={props.questionFeedback ?? null}
          submitResult={props.submitResult}
        />
      )}
    </div>
  ) : isUnavailable ? (
    <div
      className="flex flex-wrap items-center gap-3"
      data-testid="bottom-action-bar"
    >
      <UnavailableActionBar
        canNavigatePrevious={props.canNavigatePrevious}
        canNavigateNext={props.canNavigateNext}
        endLabel={isExamMode ? 'Review & Submit' : endSessionLabel}
        hasNextQuestion={props.hasNextQuestion}
        hasPreviousQuestion={props.hasPreviousQuestion}
        isPending={props.isPending}
        loadState={props.loadState}
        onEndSession={props.onEndSession}
        onNextQuestion={props.onNextQuestion}
        onPreviousQuestion={props.onPreviousQuestion}
      />
    </div>
  ) : null;

  return (
    <div className={cn('space-y-6', ignoresPresses && 'pointer-events-none')}>
      {props.topContent}
      <div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-baseline sm:justify-between">
          <div>
            <h1
              id={titleId}
              className="text-2xl font-bold font-heading tracking-tight text-foreground"
            >
              {title}
            </h1>
            <p
              id={descriptionId}
              className="mt-1 text-base text-muted-foreground"
              aria-live="polite"
            >
              {description}
            </p>
          </div>
          <div
            className="flex items-center gap-3"
            data-testid="question-header-actions"
          >
            {isExamMode ? props.examTimer : null}
            {isExamMode && props.onToggleMarkForReview && !isUnavailable ? (
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                aria-pressed={isMarkedForReview}
                disabled={
                  props.isMarkingForReview ||
                  props.isPending ||
                  props.loadState.status === 'loading'
                }
                onClick={props.onToggleMarkForReview}
              >
                {isMarkedForReview ? 'Unmark review' : 'Mark for review'}
              </Button>
            ) : null}
            {props.onEndSession && !isExamMode ? (
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                disabled={
                  props.isPending || props.loadState.status === 'loading'
                }
                onClick={props.onEndSession}
              >
                {endSessionLabel}
              </Button>
            ) : (!isExamMode && !props.onEndSession) ||
              (isExamMode && !props.onToggleMarkForReview) ? (
              <Button
                asChild
                variant="link"
                className={headerActionLinkClasses}
              >
                <Link href={backLink.href}>{backLink.label}</Link>
              </Button>
            ) : null}
          </div>
        </div>
        {props.belowHeadingContent}
      </div>

      <section
        id={props.questionPanelId}
        ref={props.questionAreaRef}
        data-testid="active-question-panel"
        aria-labelledby={questionPanelLabelledBy}
        tabIndex={-1}
        className="space-y-6 outline-none ring-focus"
      >
        {props.loadState.status === 'error' ? (
          <ErrorCard>
            <div>{props.loadState.message}</div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={props.isPending}
                onClick={props.onTryAgain}
              >
                Try again
              </Button>
              <Button asChild variant="outline">
                <Link href={ROUTES.APP_DASHBOARD}>Return to dashboard</Link>
              </Button>
            </div>
          </ErrorCard>
        ) : null}

        {props.loadState.status === 'loading' ? (
          <Card className="gap-0 rounded-2xl p-6 text-sm text-muted-foreground shadow-sm">
            <output aria-live="polite">Loading question…</output>
          </Card>
        ) : null}

        {props.bookmarkStatus === 'error' ? (
          <ErrorCard>
            <div>Bookmarks unavailable.</div>
            {props.onRetryBookmarks ? (
              <div className="mt-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={props.onRetryBookmarks}
                >
                  Retry bookmarks
                </Button>
              </div>
            ) : null}
          </ErrorCard>
        ) : null}

        {unavailable !== null ? (
          <Card role="status" className="gap-0 p-4 text-sm">
            <p className="font-medium text-foreground">
              {questionAvailabilitySessionHeading(unavailable.availability)}
            </p>
            <p className="text-muted-foreground">
              {unavailable.countsIfEndedNow
                ? "It can't be answered here. Continue to the next question."
                : "It can't be answered here. It won't count toward your score. Continue to the next question."}
            </p>
          </Card>
        ) : null}

        {props.loadState.status === 'ready' &&
        props.question === null &&
        !isUnavailable ? (
          <Card className="gap-0 rounded-2xl p-6 text-sm text-muted-foreground shadow-sm">
            <div>No more questions found.</div>
            {props.onEndSession ? (
              <div className="mt-4">
                <Button
                  type="button"
                  className="rounded-full"
                  disabled={props.isPending}
                  onClick={props.onEndSession}
                >
                  {endSessionLabel}
                </Button>
              </div>
            ) : null}
          </Card>
        ) : null}

        {props.question || feedbackResult ? (
          <div ref={questionRef} className="space-y-6">
            <QuestionSurfaceBody
              question={props.question}
              selectedChoiceId={props.selectedChoiceId}
              correctChoiceId={correctChoiceId}
              disabled={
                props.isPending ||
                props.loadState.status === 'loading' ||
                isAnswerLocked
              }
              canSubmitSelectedChoice={canSubmitSelectedChoice}
              onSelectChoice={props.onSelectChoice}
              onSubmitSelectedChoice={
                props.onSubmit
                  ? () => {
                      props.onSubmit?.();
                    }
                  : undefined
              }
              feedback={feedbackResult ? { ...feedbackResult, ungraded } : null}
              feedbackRef={feedbackRef}
              beforeQuestionCard={
                // Pattern Registry F-12: the session keeps the revision its
                // item was bound to after a newer one became current.
                props.question?.superseded ? (
                  <QuestionUpdateNotice
                    variant="session"
                    keyCorrected={props.question.answerKeyChanged}
                  />
                ) : undefined
              }
            />
          </div>
        ) : null}
      </section>

      {actionBar}
      {feedbackResult && props.questionFeedback ? (
        <QuestionRatingFooter
          rating={props.questionFeedback.rating}
          feedbackStatus={props.questionFeedback.feedbackStatus}
          onRate={props.questionFeedback.onRate}
        />
      ) : null}
    </div>
  );
}
