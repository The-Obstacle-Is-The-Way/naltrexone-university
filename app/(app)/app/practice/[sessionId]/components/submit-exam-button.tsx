import { useRef } from 'react';
import {
  fireAndForget,
  logUnhandledAsyncError,
} from '@/app/(app)/app/practice/fire-and-forget';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

export function SubmitExamButton({
  isPending,
  scoredUnansweredCount,
  onFinalizeReview,
}: {
  isPending: boolean;
  scoredUnansweredCount: number | null;
  onFinalizeReview: () => Promise<boolean | undefined>;
}) {
  const isFinalizingRef = useRef(false);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" className="rounded-full" disabled={isPending}>
          {isPending ? 'Submitting…' : 'Submit exam'}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Submit exam?</AlertDialogTitle>
          <AlertDialogDescription>
            This will end the session and save your results.
            {/* ADR-022 Decision 5: only the items that will be scored. */}
            {scoredUnansweredCount === null ? (
              <span className="mt-2 block text-destructive">
                The review is unavailable. Unanswered questions that count
                toward your score will be marked incorrect.
              </span>
            ) : scoredUnansweredCount > 0 ? (
              <span className="mt-2 block text-destructive">
                You have {scoredUnansweredCount} unanswered{' '}
                {scoredUnansweredCount === 1 ? 'question' : 'questions'} that
                will be scored as incorrect.
              </span>
            ) : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel type="button">
            {scoredUnansweredCount === null ? 'Cancel' : 'Keep reviewing'}
          </AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant="destructive"
            disabled={isPending}
            onClick={() => {
              if (isPending) return;
              if (isFinalizingRef.current) return;
              isFinalizingRef.current = true;

              fireAndForget(
                Promise.resolve()
                  .then(() => onFinalizeReview())
                  .finally(() => {
                    isFinalizingRef.current = false;
                  }),
                logUnhandledAsyncError,
              );
            }}
          >
            Confirm submit
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
