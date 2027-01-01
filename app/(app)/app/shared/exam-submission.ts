import { ROUTES } from '@/lib/routes';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import type {
  FinalizeExamAnswersOutput,
  finalizeExamAnswers,
} from '@/src/adapters/controllers/practice-controller';

/**
 * Submits an exam whose time has run out, with the last choice. It is a request
 * to a route, not a server action: Next sends a page's server actions one at a
 * time, so a slow one could hold this back until the server no longer takes
 * that choice (BUG-412). Before zero nothing is unsaved, and finalizeExamAnswers
 * waits its turn: what the learner does next must not overtake it.
 */
export async function submitExpiredExam(
  input: RequestOf<typeof finalizeExamAnswers>,
): Promise<ActionResult<FinalizeExamAnswersOutput>> {
  // Next adds this to its own requests, so an open page keeps calling the
  // release it came from (Skew Protection).
  const deploymentId = process.env.NEXT_DEPLOYMENT_ID;
  try {
    const response = await fetch(ROUTES.EXAM_SUBMISSION, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(deploymentId ? { 'x-deployment-id': deploymentId } : {}),
      },
      body: JSON.stringify(input),
    });
    if (response.ok) return await response.json();
    throw new Error(`Status ${response.status}`);
  } catch (cause) {
    // The page shows this to the learner.
    throw new Error('Your exam could not be submitted. Please try again.', {
      cause,
    });
  }
}
