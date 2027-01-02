import { type ZodError, z } from 'zod';
import { getSessionClerkUserId } from '@/lib/session-clerk-user-id';
import type { Logger } from '@/src/application/ports/logger';
import type { PageRequest } from '@/src/application/ports/operational-alerts';
import {
  type AfterReplyDeps,
  alertAfterReply,
  appAfterReplyDeps,
  withoutFailing,
} from './alert-after-reply';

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

type ReportDeps = AfterReplyDeps & {
  getSessionClerkUserId: () => Promise<string | null>;
  logger: Pick<Logger, 'warn' | 'error'>;
};

const defaultDeps: ReportDeps = { ...appAfterReplyDeps, getSessionClerkUserId };

/**
 * DEBT-559: the server refused what one of our pages or forms sent. Learners
 * type very little, and the page checks it first. So the page is at fault, for
 * everyone who uses it that way.
 *
 * The log has every refusal. An alert goes to the owner only for a signed-in
 * visitor, since anyone can send a made-up request to a public page. Nothing
 * here can fail the caller, who has a reply to give.
 */
export function reportRefusedRequest(
  refused: RefusedRequest,
  deps: ReportDeps = defaultDeps,
): Promise<void> {
  const { request } = refused;
  return withoutFailing(deps.logger, { request }, async () => {
    deps.logger.warn(refused, 'page_request_refused');
    if (!(await deps.getSessionClerkUserId())) return;
    await alertAfterReply(`page_request_refused.${request}`, deps);
  });
}
