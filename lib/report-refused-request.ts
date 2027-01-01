import { type ZodError, z } from 'zod';
import { logger as appLogger } from '@/lib/logger';
import {
  loadContainerOperationalAlerts,
  raiseOperationalAlert,
} from '@/lib/operational-alerts';
import { getSessionClerkUserId } from '@/lib/session-clerk-user-id';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type { Logger } from '@/src/application/ports/logger';
import type {
  OperationalAlerts,
  PageRequest,
} from '@/src/application/ports/operational-alerts';

export type RefusedRequest = {
  request: PageRequest;
  /** Why, in our own words. */
  message: string;
  /** The names of the refused fields, never what was in them. */
  fields: readonly string[];
};

/**
 * A form that checks its own fields refuses before any request exists, so it
 * reports the request that it could not send.
 */
export function incompleteForm(
  request: PageRequest,
  error: ZodError,
): RefusedRequest {
  return {
    request,
    message: 'The form is incomplete',
    fields: Object.keys(z.flattenError(error).fieldErrors),
  };
}

export type ReportRefusal = (refused: RefusedRequest) => Promise<void>;

type ReportDeps = {
  getSessionClerkUserId: () => Promise<string | null>;
  runAfterReply: (work: () => Promise<void>) => Promise<void>;
  loadAlerts: () => Promise<OperationalAlerts>;
  logger: Pick<Logger, 'warn' | 'error'>;
};

const defaultDeps: ReportDeps = {
  getSessionClerkUserId,
  async runAfterReply(work) {
    const { after } = await import('next/server');
    after(work);
  },
  loadAlerts: loadContainerOperationalAlerts,
  logger: appLogger,
};

/**
 * DEBT-559: the server refused what one of our pages or forms sent. Learners
 * type very little, and the page checks it first. So the page is at fault, and
 * its button fails for everyone who uses it that way.
 *
 * The log has every refusal. An alert goes to the owner only for a signed-in
 * visitor, since anyone can send a made-up request to a public page. Nothing
 * here can fail the caller, who has a reply to give.
 */
export async function reportRefusedRequest(
  refused: RefusedRequest,
  deps: ReportDeps = defaultDeps,
): Promise<void> {
  try {
    deps.logger.warn(refused, 'page_request_refused');
    if (!(await deps.getSessionClerkUserId())) return;
    await deps.runAfterReply(() =>
      raiseOperationalAlert(
        deps.loadAlerts,
        `page_request_refused.${refused.request}`,
      ),
    );
  } catch (error) {
    try {
      deps.logger.error(
        {
          request: refused.request,
          error: projectSafeErrorDiagnostics(error),
        },
        'page_request_refusal_not_reported',
      );
    } catch {
      // A report that cannot be made must not change the caller's reply.
    }
  }
}
