import { ZodError } from 'zod';
import { ApplicationError } from '@/src/application/errors';

/**
 * DEBT-559: a reply of ours failed our own check. The request itself was fine,
 * and may have been carried out.
 */
export class BrokenReplyError extends ApplicationError {
  constructor(cause: ZodError) {
    super('INTERNAL_ERROR', 'Our reply failed its own check', undefined, {
      cause,
    });
    this.name = 'BrokenReplyError';
  }
}

/**
 * For an error thrown once the input has passed its check: from there on, a
 * refusal by a schema is about our reply.
 */
export function asBrokenReply(error: unknown): unknown {
  return error instanceof ZodError ? new BrokenReplyError(error) : error;
}
