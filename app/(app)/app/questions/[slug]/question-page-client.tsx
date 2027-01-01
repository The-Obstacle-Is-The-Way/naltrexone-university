'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { ReviewQuestionNavigator } from '@/app/(app)/app/questions/[slug]/components/review-question-navigator';
import { ErrorCard } from '@/components/error-card';
import { QuestionAvailabilityNotice } from '@/components/question/question-availability-notice';
import type { QuestionFeedbackRatingProps } from '@/components/question/question-feedback-rating';
import { QuestionRatingFooter } from '@/components/question/question-rating-footer';
import {
  QuestionReportDialog,
  type QuestionReportDialogProps,
} from '@/components/question/question-report-dialog';
import { QuestionSurfaceBody } from '@/components/question/question-surface-body';
import {
  currentVersionLinkLabel,
  QuestionUpdateNotice,
} from '@/components/question/question-update-notice';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  type QuestionMode,
  type QuestionOrigin,
  ROUTES,
  toPracticeSessionRoute,
  toQuestionRoute,
} from '@/lib/routes';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';
import { ungradedReason } from '@/src/domain/services';
import {
  type QuestionPageBookmarkStatus,
  useQuestionPageModel,
} from './hooks/use-question-page-model';
import { QUESTION_LOADING_STATUS } from './question-loading-status';
import type {
  LoadState,
  QuestionPageSubmitResult,
  ReviewHydrationState,
  SessionNavigation,
  SessionUnansweredReveal,
} from './question-page-logic';

// WHY: This file exceeds the 300-line soft guideline intentionally.
// Biome's line limit covers test files only; DEBT-224 keeps 300 lines as the design guideline.
// It is a deep module (Ousterhout) with a single responsibility: compose question review page UI with origin-aware navigation and controller wiring.
// Splitting would decouple route-origin parsing and navigation contracts from rendering, increasing risk of inconsistent back-link and session-navigation behavior.
// Reviewed in DEBT-224 audit (2026-02-18).
// Keep parseQuestionOrigin in sync with QuestionOrigin in '@/lib/routes'.
function parseQuestionOrigin(value: string | undefined): QuestionOrigin | null {
  if (value === 'dashboard') return value;
  if (value === 'bookmarks') return value;
  if (value === 'practice') return value;
  if (value === 'history') return value;
  if (value === 'summary') return value;
  return null;
}

function parseQuestionMode(value: string | undefined): QuestionMode | null {
  if (value === 'review') return value;
  return null;
}

function parseHistoryHref(value: string | undefined): string | null {
  if (!value) return null;
  const prefix = `${ROUTES.APP_HISTORY}?`;
  if (!value.startsWith(prefix)) return null;
  try {
    const parsed = new URL(value, 'http://localhost');
    const tab = parsed.searchParams.get('tab');
    if (tab !== 'sessions' && tab !== 'questions') return null;
    return value;
  } catch {
    return null;
  }
}

const MAX_HISTORY_SEQUENCE_LENGTH = 20;
const HISTORY_SEQUENCE_SLUG_PATTERN = /^[a-z0-9-]+$/;

export function parseHistorySequence(
  value: string | undefined,
): string[] | null {
  if (!value) return null;
  const slugs = value
    .split(',')
    .map((slug) => slug.trim())
    .filter((slug) => HISTORY_SEQUENCE_SLUG_PATTERN.test(slug))
    .slice(0, MAX_HISTORY_SEQUENCE_LENGTH);

  if (slugs.length === 0) return null;
  return slugs;
}

function parseHistoryIndex(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

// The shape `zUuid` accepts (src/adapters/shared/zod-schemas.ts), as a pattern
// so this client component does not bundle zod.
const SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseSessionId(value: string | undefined): string | null {
  return value && SESSION_ID_PATTERN.test(value) ? value : null;
}

function getOriginUi(
  origin: QuestionOrigin | null,
  sessionIdParam?: string,
  historyHref?: string,
): {
  backHref: string;
  backLabel: string;
  subtitle: string;
} {
  const resolvedOrigin = origin ?? 'dashboard';
  const sessionId = parseSessionId(sessionIdParam);
  const resolvedHistoryHref = parseHistoryHref(historyHref);

  if (resolvedOrigin === 'history') {
    return {
      backHref:
        resolvedHistoryHref ??
        (sessionId
          ? `${ROUTES.APP_HISTORY}?tab=sessions`
          : `${ROUTES.APP_HISTORY}?tab=questions`),
      backLabel: 'Back to History',
      subtitle: 'Reviewing a question from your history.',
    };
  }

  if (resolvedOrigin === 'summary') {
    return {
      backHref: sessionId
        ? toPracticeSessionRoute(sessionId)
        : ROUTES.APP_PRACTICE,
      backLabel: sessionId ? 'Back to Summary' : 'Back to Practice',
      subtitle: 'Reviewing a question from your session summary.',
    };
  }

  if (resolvedOrigin === 'bookmarks') {
    return {
      backHref: ROUTES.APP_BOOKMARKS,
      backLabel: 'Back to Bookmarks',
      subtitle: 'Reviewing a bookmarked question.',
    };
  }

  if (resolvedOrigin === 'practice') {
    return {
      backHref: sessionId
        ? toPracticeSessionRoute(sessionId)
        : ROUTES.APP_PRACTICE,
      backLabel: sessionId ? 'Back to Session' : 'Back to Practice',
      subtitle: 'Review a question from your practice history.',
    };
  }

  return {
    backHref: ROUTES.APP_DASHBOARD,
    backLabel: 'Back to Dashboard',
    subtitle: 'Review a question from your recent activity.',
  };
}

export type QuestionViewProps = {
  loadState: LoadState;
  question: GetQuestionBySlugOutput | null;
  selectedChoiceId: string | null;
  submitResult: QuestionPageSubmitResult | null;
  isLoadingPreviousAttempt?: boolean | undefined;
  reviewHydrationState?: ReviewHydrationState | null | undefined;
  sessionUnansweredReveal?: SessionUnansweredReveal | null | undefined;
  sessionNavigation: SessionNavigation | null;
  canSubmit: boolean;
  isPending: boolean;
  bookmarkStatus?: QuestionPageBookmarkStatus | undefined;
  isBookmarkHydrated?: boolean | undefined;
  isBookmarked?: boolean | undefined;
  questionFeedback?:
    | (QuestionFeedbackRatingProps & {
        isReportOpen: boolean;
        openReport: (open?: boolean) => void;
        submitReport: QuestionReportDialogProps['submitReport'];
      })
    | null
    | undefined;
  mode?: QuestionMode | null | undefined;
  origin?: QuestionOrigin | null | undefined;
  sessionId?: string | undefined;
  historyHref?: string | undefined;
  reviewSessionMode?: 'tutor' | 'exam' | null | undefined;
  onTryAgain: () => void;
  onToggleBookmark?: (() => void) | undefined;
  onSelectChoice: (choiceId: string) => void;
  onSubmit: () => void;
  onReattempt: () => void;
  onAnswerAsNew?: (() => void) | undefined;
};

export function QuestionView(props: QuestionViewProps) {
  const sessionUnansweredReveal = props.sessionUnansweredReveal ?? null;
  const reviewHydrationState = props.reviewHydrationState ?? null;
  const reviewSessionMode = props.reviewSessionMode ?? null;
  const isReviewMode = props.mode === 'review';
  // Pattern Registry F-11: a question no longer available that the learner
  // answered stays reviewable, with its notice and navigation only (ADR-021
  // §3, ADR-022).
  const unavailability =
    isReviewMode &&
    props.question &&
    props.question.availability !== 'available'
      ? props.question.availability
      : null;
  const isWithdrawn = unavailability !== null;
  // Pattern Registry F-12: updated since the learner saw it; F-11 takes
  // precedence.
  const isSuperseded = !isWithdrawn && props.question?.superseded === true;
  // The server grades a new answer on the current version, whose choices have
  // their own IDs. A replaced version links there instead (BUG-400).
  const canAnswer = !isWithdrawn && !isSuperseded;
  const isSessionReviewUnansweredReveal = sessionUnansweredReveal !== null;
  const isReviewHydrationError =
    isReviewMode && reviewHydrationState === 'hydration_error';
  const shouldShowReattempt =
    (props.submitResult !== null || isSessionReviewUnansweredReveal) &&
    reviewSessionMode !== 'exam' &&
    canAnswer;
  const onAnswerAsNew = props.onAnswerAsNew ?? (() => undefined);
  const correctChoiceId =
    sessionUnansweredReveal?.correctChoiceId ??
    props.submitResult?.correctChoiceId ??
    null;
  const originUi = getOriginUi(
    props.origin ?? null,
    props.sessionId,
    props.historyHref,
  );
  const shouldRenderBottomActionBar =
    !props.isLoadingPreviousAttempt && !isReviewHydrationError;
  // The bottom bar carries History's Back link. When an error hides the bar,
  // the link moves beside the heading, so a failed review keeps its exit
  // (BUG-393). A first load does not move it, or every review would show it at
  // the top and then below.
  const isBottomBarHiddenByError =
    !shouldRenderBottomActionBar &&
    (props.loadState.status === 'error' || isReviewHydrationError);
  const shouldShowTopBackLink =
    props.origin !== 'history' || isBottomBarHiddenByError;

  const navPrev =
    props.sessionNavigation && props.sessionNavigation.currentIndex > 0
      ? props.sessionNavigation.questions[
          props.sessionNavigation.currentIndex - 1
        ]
      : null;
  const navNext =
    props.sessionNavigation &&
    props.sessionNavigation.currentIndex <
      props.sessionNavigation.questions.length - 1
      ? props.sessionNavigation.questions[
          props.sessionNavigation.currentIndex + 1
        ]
      : null;
  const historySeqParam = props.sessionNavigation?.historySequence?.join(',');
  const reattemptLabel = props.submitResult?.isCorrect
    ? 'Practice Again'
    : 'Try Again';
  const bookmarkStatus = props.bookmarkStatus ?? 'loading';
  const isBookmarkHydrated = props.isBookmarkHydrated ?? false;
  const isBookmarked = props.isBookmarked ?? false;
  const onToggleBookmark = props.onToggleBookmark ?? (() => undefined);
  const questionFeedback = props.questionFeedback ?? null;
  const questionSurfaceQuestion =
    props.question && !props.isLoadingPreviousAttempt && !isReviewHydrationError
      ? props.question
      : null;
  // ADR-022 Amendment 2026-10-05 (DEBT-498): a reviewed answer no score
  // counts is shown ungraded.
  const ungraded =
    isReviewMode &&
    props.question &&
    props.submitResult &&
    !props.submitResult.isOmitted
      ? ungradedReason({
          availability: props.question.availability,
          keyCorrected: props.question.answerKeyChanged,
        })
      : null;
  const questionSurfaceFeedback =
    (props.submitResult || sessionUnansweredReveal) &&
    !props.isLoadingPreviousAttempt
      ? {
          isCorrect: props.submitResult?.isCorrect ?? false,
          ungraded,
          isOmitted: props.submitResult?.isOmitted ?? false,
          isUnanswered:
            isSessionReviewUnansweredReveal &&
            !(props.submitResult?.isOmitted ?? false),
          explanationMd:
            props.submitResult?.explanationMd ??
            sessionUnansweredReveal?.explanationMd ??
            null,
          referenceMd:
            props.submitResult?.referenceMd ??
            sessionUnansweredReveal?.referenceMd ??
            null,
          choiceExplanations:
            props.submitResult?.choiceExplanations ??
            sessionUnansweredReveal?.choiceExplanations ??
            [],
        }
      : null;
  const shouldRenderQuestionSurface =
    questionSurfaceQuestion !== null || questionSurfaceFeedback !== null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-baseline sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold font-heading tracking-tight text-foreground">
            Question
          </h1>
          <p className="mt-1 text-base text-muted-foreground">
            {originUi.subtitle}
          </p>
        </div>
        {shouldShowTopBackLink ? (
          <Link
            href={originUi.backHref}
            className="rounded-md text-sm font-medium text-muted-foreground transition-colors hover:text-foreground ring-focus"
          >
            {originUi.backLabel}
          </Link>
        ) : null}
      </div>

      {props.sessionNavigation ? (
        <>
          <ReviewQuestionNavigator
            navigation={props.sessionNavigation}
            historyHref={props.historyHref}
          />
          <p className="text-center text-sm text-muted-foreground">
            Question {props.sessionNavigation.currentIndex + 1} of{' '}
            {props.sessionNavigation.questions.length}
          </p>
        </>
      ) : null}

      {props.loadState.status === 'error' ? (
        <ErrorCard>
          <div>{props.loadState.message}</div>
          <Button
            type="button"
            variant="outline"
            className="mt-4 rounded-full"
            onClick={props.onTryAgain}
          >
            Try again
          </Button>
        </ErrorCard>
      ) : null}

      {/* Shown in review mode too: the review waits for this load first, and
          hiding the status there left only the page's header (BUG-388). */}
      {props.loadState.status === 'loading' ? (
        <Card className="gap-0 rounded-2xl p-6 text-sm text-muted-foreground shadow-sm">
          <output aria-live="polite">{QUESTION_LOADING_STATUS}</output>
        </Card>
      ) : null}

      {props.loadState.status === 'ready' && props.isLoadingPreviousAttempt ? (
        <Card className="gap-0 rounded-2xl p-6 text-sm text-muted-foreground shadow-sm">
          <output aria-live="polite">Loading review…</output>
        </Card>
      ) : null}

      {props.loadState.status === 'ready' &&
      !props.isLoadingPreviousAttempt &&
      isReviewHydrationError ? (
        <Card className="gap-4 rounded-2xl border-warning/50 bg-warning/5 p-6 text-sm text-foreground shadow-sm">
          <div>Could not load your previous answer.</div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              onClick={props.onTryAgain}
            >
              Retry load
            </Button>
            {canAnswer ? (
              <Button
                type="button"
                className="rounded-full"
                onClick={onAnswerAsNew}
              >
                Answer as new
              </Button>
            ) : null}
            {isSuperseded && props.question ? (
              <Button asChild className="rounded-full">
                <Link href={toQuestionRoute(props.question.slug)}>
                  {currentVersionLinkLabel(props.question.answerKeyChanged)}
                </Link>
              </Button>
            ) : null}
          </div>
        </Card>
      ) : null}

      {props.loadState.status === 'ready' &&
      props.question === null &&
      !props.isLoadingPreviousAttempt ? (
        <Card className="gap-0 rounded-2xl p-6 text-sm text-muted-foreground shadow-sm">
          Question not found.
        </Card>
      ) : null}

      {shouldRenderQuestionSurface ? (
        <QuestionSurfaceBody
          question={questionSurfaceQuestion}
          selectedChoiceId={props.selectedChoiceId}
          correctChoiceId={correctChoiceId}
          disabled={
            props.isPending ||
            props.loadState.status === 'loading' ||
            props.submitResult !== null ||
            isSessionReviewUnansweredReveal
          }
          onSelectChoice={props.onSelectChoice}
          feedback={questionSurfaceFeedback}
          beforeQuestionCard={
            isWithdrawn || isSuperseded || isSessionReviewUnansweredReveal ? (
              <>
                {isSuperseded && props.question ? (
                  <QuestionUpdateNotice
                    variant="review"
                    slug={props.question.slug}
                    keyCorrected={props.question.answerKeyChanged}
                  />
                ) : null}
                {unavailability ? (
                  <QuestionAvailabilityNotice availability={unavailability} />
                ) : null}
                {isSessionReviewUnansweredReveal ? (
                  <Card
                    className="gap-0 rounded-2xl border-warning/50 bg-warning/5 p-4 text-sm text-foreground shadow-sm"
                    role="status"
                  >
                    You did not answer this question during this session.
                  </Card>
                ) : null}
              </>
            ) : null
          }
        />
      ) : null}

      {shouldRenderBottomActionBar ? (
        <div
          className="flex flex-col gap-3 sm:flex-row"
          data-testid="bottom-action-bar"
        >
          {props.sessionNavigation ? (
            navPrev ? (
              <Button asChild variant="outline" className="rounded-full">
                <Link
                  href={toQuestionRoute(navPrev.slug, {
                    from: props.sessionNavigation.from,
                    mode: 'review',
                    sessionId: props.sessionNavigation.sessionId,
                    historyHref: props.historyHref,
                    historySeq: historySeqParam,
                    historyIndex: historySeqParam
                      ? props.sessionNavigation.currentIndex - 1
                      : undefined,
                  })}
                >
                  Previous
                </Link>
              </Button>
            ) : (
              <span />
            )
          ) : null}

          {!props.submitResult &&
          !isSessionReviewUnansweredReveal &&
          canAnswer ? (
            <Button
              type="button"
              className="rounded-full"
              disabled={
                !props.canSubmit ||
                props.isPending ||
                props.loadState.status === 'loading'
              }
              onClick={props.onSubmit}
            >
              Submit
            </Button>
          ) : null}

          {shouldShowReattempt ? (
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              disabled={props.isPending}
              onClick={props.onReattempt}
            >
              {reattemptLabel}
            </Button>
          ) : null}

          {isReviewMode &&
          props.question &&
          isBookmarkHydrated &&
          !isWithdrawn ? (
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              aria-pressed={isBookmarked}
              disabled={bookmarkStatus === 'saving' || props.isPending}
              onClick={onToggleBookmark}
            >
              {isBookmarked ? 'Remove bookmark' : 'Bookmark'}
            </Button>
          ) : null}

          {isReviewMode &&
          props.question &&
          questionFeedback &&
          !isWithdrawn ? (
            <QuestionReportDialog
              open={questionFeedback.isReportOpen}
              onOpenChange={questionFeedback.openReport}
              submitReport={questionFeedback.submitReport}
              disabled={props.isPending}
            />
          ) : null}

          {props.sessionNavigation ? (
            navNext ? (
              <Button asChild variant="outline" className="rounded-full">
                <Link
                  href={toQuestionRoute(navNext.slug, {
                    from: props.sessionNavigation.from,
                    mode: 'review',
                    sessionId: props.sessionNavigation.sessionId,
                    historyHref: props.historyHref,
                    historySeq: historySeqParam,
                    historyIndex: historySeqParam
                      ? props.sessionNavigation.currentIndex + 1
                      : undefined,
                  })}
                >
                  Next
                </Link>
              </Button>
            ) : (
              <span />
            )
          ) : null}

          {props.origin === 'history' ||
          props.sessionNavigation ||
          props.submitResult ? (
            <Button asChild variant="ghost" className="rounded-full">
              <Link href={originUi.backHref}>{originUi.backLabel}</Link>
            </Button>
          ) : null}
        </div>
      ) : null}
      {shouldRenderBottomActionBar &&
      isReviewMode &&
      props.question &&
      questionFeedback &&
      !isWithdrawn ? (
        <QuestionRatingFooter
          rating={questionFeedback.rating}
          feedbackStatus={questionFeedback.feedbackStatus}
          onRate={questionFeedback.onRate}
        />
      ) : null}
    </div>
  );
}

type QuestionPageClientProps = {
  slug: string;
  from?: string | undefined;
  mode?: string | undefined;
  sessionId?: string | undefined;
  attemptId?: string | undefined;
  historyHref?: string | undefined;
  historySeq?: string | undefined;
  historyIndex?: string | undefined;
};

/**
 * Next.js keeps one page per question, whatever the rest of its address. Each
 * review shows its own version and answer, so each starts with its own state.
 */
export default function QuestionPageClient(props: QuestionPageClientProps) {
  const { mode, sessionId, attemptId } = props;
  return (
    <QuestionPageWithModel
      key={JSON.stringify([mode, sessionId, attemptId])}
      {...props}
    />
  );
}

function QuestionPageWithModel({
  slug,
  from,
  mode,
  sessionId,
  attemptId,
  historyHref,
  historySeq,
  historyIndex,
}: QuestionPageClientProps) {
  const origin = parseQuestionOrigin(from);
  const parsedMode = parseQuestionMode(mode);
  const parsedHistorySequence = useMemo(
    () => parseHistorySequence(historySeq),
    [historySeq],
  );
  const parsedHistoryIndex = useMemo(
    () => parseHistoryIndex(historyIndex),
    [historyIndex],
  );
  const controller = useQuestionPageModel({
    slug,
    mode: parsedMode,
    from: origin,
    sessionId,
    attemptId,
    historySequence: parsedHistorySequence,
    historyIndex: parsedHistoryIndex,
  });
  return (
    <QuestionView
      {...controller}
      mode={parsedMode}
      origin={origin}
      sessionId={sessionId}
      historyHref={historyHref}
      reviewSessionMode={controller.reviewSessionMode}
    />
  );
}
