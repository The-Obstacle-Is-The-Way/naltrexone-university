import { NextResponse } from 'next/server';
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
) {
  return async function submitExam(request: Request): Promise<Response> {
    if (!isFromThisSite(request))
      return NextResponse.json(
        { error: 'Forbidden' },
        { status: HTTP_FORBIDDEN },
      );

    let input: unknown;
    try {
      input = await request.json();
    } catch {
      // Not JSON, so not from the exam page. Nothing was submitted.
      return NextResponse.json(
        { error: 'Bad request' },
        { status: HTTP_BAD_REQUEST },
      );
    }
    return NextResponse.json(await finalizeExamAnswers(input));
  };
}
