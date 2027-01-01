'use client';

import type * as React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { QuestionReportControls } from '@/components/question/hooks/use-question-report';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useNotification } from '@/components/ui/notification-provider';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { MAX_QUESTION_FEEDBACK_COMMENT_LENGTH } from '@/src/adapters/shared/validation-limits';
import {
  AllQuestionFeedbackCategories,
  type QuestionFeedbackCategory,
} from '@/src/domain/value-objects';

const CATEGORY_LABELS: Record<QuestionFeedbackCategory, string> = {
  incorrect_answer: 'Incorrect answer',
  ambiguous_wording: 'Ambiguous wording',
  typo_formatting: 'Typo or formatting',
  outdated_reference: 'Outdated reference',
  other: 'Other',
};

const CATEGORY_VALIDATION_MESSAGE = 'Choose a category to send your feedback.';
const SENT_MESSAGE = 'Thanks — our editors will take a look.';
const FAILED_MESSAGE =
  "Couldn't send your feedback. Check your connection and try again.";
// For a learner who has moved on, and may have sent another report since.
const LATE_FAILED_MESSAGE =
  "Your earlier feedback wasn't sent. Check your connection and try again.";
const NEAR_LIMIT_REMAINING_COUNT = 100;
// PointerEvent.button of a mouse's Back button. Forward is the next number.
const MOUSE_BACK_BUTTON = 3;

/** A radio is only a point in its card, and the browser shows no more of it. */
function showCard(radio: Element) {
  radio.closest('label')?.scrollIntoView({ block: 'nearest' });
}

export type QuestionReportDialogProps = {
  report: QuestionReportControls;
  disabled?: boolean;
};

export type QuestionReportDialogFormProps = {
  category: QuestionFeedbackCategory | null;
  comment: string;
  validationError: string | null;
  isSubmitting: boolean;
  hasFailed: boolean;
  descriptionId: string;
  failureId: string;
  onCancel: () => void;
  onCategoryChange: (category: QuestionFeedbackCategory) => void;
  onCommentChange: (comment: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  formRef?: React.Ref<HTMLFormElement>;
  /** The chosen category, or the first one. */
  currentCategoryInputRef?: React.Ref<HTMLInputElement>;
  submitButtonRef?: React.Ref<HTMLButtonElement>;
};

export function QuestionReportDialogForm({
  category,
  comment,
  validationError,
  isSubmitting,
  hasFailed,
  descriptionId,
  failureId,
  onCancel,
  onCategoryChange,
  onCommentChange,
  onSubmit,
  formRef,
  currentCategoryInputRef,
  submitButtonRef,
}: QuestionReportDialogFormProps) {
  // A page the learner left stays in the document, and can have this form open.
  const commentId = useId();
  const errorId = useId();
  const counterId = useId();
  const remainingCharacters =
    MAX_QUESTION_FEEDBACK_COMMENT_LENGTH - comment.length;
  const isNearLimit = remainingCharacters <= NEAR_LIMIT_REMAINING_COUNT;

  return (
    <form
      ref={formRef}
      className="flex min-h-0 flex-col gap-4"
      onSubmit={onSubmit}
    >
      {/* Only this part scrolls, so the message and the buttons stay in view.
          It is `relative` for the sr-only radios, to move with their cards. */}
      <div className="relative -mx-6 -mt-6 space-y-4 overflow-y-auto border-border border-b px-6 pt-6 pb-4">
        <DialogHeader>
          <DialogTitle>Give feedback</DialogTitle>
          <DialogDescription id={descriptionId}>
            Spotted an issue or have a suggestion? This goes to our medical
            editors and won't affect your score.
          </DialogDescription>
        </DialogHeader>
        <fieldset
          className="space-y-2"
          aria-describedby={validationError ? errorId : undefined}
          onFocus={({ target }) => {
            // For the keyboard only: a card should not move under the pointer.
            if (target.matches(':focus-visible')) showCard(target);
          }}
        >
          <legend className="text-sm font-medium text-foreground">
            What's this about?
          </legend>
          <div className="grid gap-2">
            {AllQuestionFeedbackCategories.map((option, index) => {
              const selected = category === option;
              const isCurrent = category ? selected : index === 0;

              return (
                <label
                  key={option}
                  className={cn(
                    'block w-full scroll-my-2 rounded-xl border border-foreground/50 bg-background/50 p-4 text-left shadow-sm transition-colors focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px] dark:border-foreground/40 dark:bg-background/50',
                    !selected &&
                      !isSubmitting &&
                      'cursor-pointer hover:border-foreground/55 hover:bg-foreground/[0.06] dark:hover:border-foreground/50 dark:hover:bg-foreground/[0.05]',
                    selected &&
                      'border-ring bg-foreground/[0.08] dark:border-foreground/70 dark:bg-foreground/[0.12]',
                    isSubmitting && 'cursor-not-allowed opacity-50',
                  )}
                >
                  <input
                    ref={isCurrent ? currentCategoryInputRef : undefined}
                    type="radio"
                    name="category"
                    value={option}
                    checked={selected}
                    // Tab stops at one radio of a group. The dialog's own Tab
                    // handling does not know that.
                    tabIndex={isCurrent ? 0 : -1}
                    disabled={isSubmitting}
                    onChange={() => onCategoryChange(option)}
                    className="sr-only"
                  />
                  <span className="text-base text-foreground">
                    {CATEGORY_LABELS[option]}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="space-y-2">
          <label
            htmlFor={commentId}
            className="text-sm font-medium text-foreground"
          >
            Add details (optional)
          </label>
          <Textarea
            id={commentId}
            name="comment"
            autoComplete="off"
            maxLength={MAX_QUESTION_FEEDBACK_COMMENT_LENGTH}
            value={comment}
            disabled={isSubmitting}
            aria-describedby={counterId}
            onChange={(event) => onCommentChange(event.currentTarget.value)}
          />
          <p
            id={counterId}
            data-testid="question-report-counter"
            aria-live="polite"
            className={cn(
              'text-sm text-muted-foreground',
              isNearLimit && 'font-medium text-warning-foreground',
            )}
          >
            {comment.length} / {MAX_QUESTION_FEEDBACK_COMMENT_LENGTH}
          </p>
        </div>
      </div>

      {validationError ? (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {validationError}
        </p>
      ) : null}
      {hasFailed ? (
        <p id={failureId} role="alert" className="text-sm text-destructive">
          {FAILED_MESSAGE}
        </p>
      ) : null}

      <DialogFooter className="flex-row flex-wrap">
        <Button
          type="button"
          variant="outline"
          className="flex-1 sm:flex-none"
          disabled={isSubmitting}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          ref={submitButtonRef}
          type="submit"
          className="flex-1 sm:flex-none"
          disabled={isSubmitting}
        >
          Submit feedback
        </Button>
      </DialogFooter>
    </form>
  );
}

export function QuestionReportDialog({
  report,
  disabled = false,
}: QuestionReportDialogProps) {
  const { notify } = useNotification();
  const [validationError, setValidationError] = useState<string | null>(null);
  const currentCategoryInputRef = useRef<HTMLInputElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  const failureId = useId();
  const isSending = report.status === 'sending';
  const hasFailed = report.status === 'failed';

  // The button is off while the report is sent, which takes the focus from it.
  const statusRef = useRef(report.status);
  statusRef.current = report.status;
  useEffect(() => {
    if (!isSending) return;
    return () => {
      if (statusRef.current === 'failed') submitButtonRef.current?.focus();
    };
  }, [isSending]);

  function focusCurrentCategory() {
    const radio = currentCategoryInputRef.current;
    if (!radio) return;
    radio.focus();
    showCard(radio);
  }

  function setOpen(open: boolean) {
    setValidationError(null);
    report.setOpen(open);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A stored report leaves its form empty, and the form then fades out.
    if (!report.isOpen) return;

    if (!report.category) {
      // The message must take its room before the category comes into view.
      flushSync(() => setValidationError(CATEGORY_VALIDATION_MESSAGE));
      focusCurrentCategory();
      return;
    }

    const news = await report.send();
    if (news === 'sent') notify({ message: SENT_MESSAGE, tone: 'success' });
    if (news === 'failed')
      notify({ message: LATE_FAILED_MESSAGE, tone: 'error' });
  }

  return (
    <Dialog open={report.isOpen} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          disabled={disabled}
        >
          Give feedback
        </Button>
      </DialogTrigger>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col"
        // Opening moves the focus, which can cut off the failure's alert, so
        // the description includes it.
        aria-describedby={
          hasFailed ? `${descriptionId} ${failureId}` : descriptionId
        }
        onOpenAutoFocus={(event) => {
          // By default the first category gets the focus. If the form comes
          // back with another one chosen, Space would then change it.
          if (isSending) return;
          event.preventDefault();
          focusCurrentCategory();
        }}
        onPointerDownOutside={(event) => {
          // The learner is leaving the page, not the form.
          if (event.detail.originalEvent.button >= MOUSE_BACK_BUTTON)
            event.preventDefault();
        }}
      >
        <QuestionReportDialogForm
          category={report.category}
          comment={report.comment}
          validationError={validationError}
          isSubmitting={isSending}
          hasFailed={hasFailed}
          descriptionId={descriptionId}
          failureId={failureId}
          onCancel={() => setOpen(false)}
          onCategoryChange={(category) => {
            report.edit({ category });
            setValidationError(null);
          }}
          onCommentChange={(comment) => report.edit({ comment })}
          onSubmit={handleSubmit}
          formRef={report.formRef}
          currentCategoryInputRef={currentCategoryInputRef}
          submitButtonRef={submitButtonRef}
        />
      </DialogContent>
    </Dialog>
  );
}
