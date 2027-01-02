import { ZodError } from 'zod';
import { isApplicationError } from '@/src/application/errors';
import { errorDiagnosticPolicy } from '@/src/application/errors/error-diagnostic-policy';

/**
 * A failure of our own, for the log and for the alert about it (DEBT-559). Not
 * a refused input, nor Next's signal during a build that a page is dynamic.
 */
export function isOwnFailure(error: unknown): boolean {
  if (error instanceof ZodError) return false;
  if (
    typeof error === 'object' &&
    error !== null &&
    'digest' in error &&
    error.digest === 'DYNAMIC_SERVER_USAGE'
  ) {
    return false;
  }
  const code = isApplicationError(error) ? error.code : undefined;
  return errorDiagnosticPolicy(code).classification === 'operational';
}
