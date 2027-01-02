'use client';

import { AlertDialogAction } from '@/components/ui/alert-dialog';

/**
 * Submits the form itself. A `type="submit"` button would depend on the
 * dialog's closing animation: without one, the dialog takes the button off the
 * page before the browser submits.
 */
export function RemoveBookmarkButton({ formId }: { formId: string }) {
  return (
    <AlertDialogAction
      variant="destructive"
      onClick={() => {
        const form = document.getElementById(formId);
        if (form instanceof HTMLFormElement) form.requestSubmit();
      }}
    >
      Remove bookmark
    </AlertDialogAction>
  );
}
