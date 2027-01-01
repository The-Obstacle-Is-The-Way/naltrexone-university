import type { ReportRefusal } from '@/lib/report-refused-request';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
} from '@/src/adapters/shared/http-status';

/** Next makes this check for a server action. A route makes its own. */
function isFromThisSite({ headers }: Request): boolean {
  const origin = headers.get('origin');
  if (!origin || !URL.canParse(origin)) return false;
  const host = headers.get('x-forwarded-host') ?? headers.get('host');
  return new URL(origin).host === host;
}

export function createExamSubmissionHandler<TOutput>(
  finalizeExamAnswers: (input: unknown) => Promise<ActionResult<TOutput>>,
  reportRefusal: ReportRefusal,
) {
  return async function submitExam(request: Request): Promise<Response> {
    if (!isFromThisSite(request)) {
      await reportRefusal({
        request: 'finalizeExamAnswers',
        message: 'The submission seems to come from another site',
        fields: [],
      });
      return Response.json({ error: 'Forbidden' }, { status: HTTP_FORBIDDEN });
    }

    let input: unknown;
    try {
      input = await request.json();
    } catch {
      // Not JSON, so not from the exam page. Nothing was submitted.
      return Response.json(
        { error: 'Bad request' },
        { status: HTTP_BAD_REQUEST },
      );
    }
    return Response.json(await finalizeExamAnswers(input));
  };
}
