import type { ZodType } from 'zod';
import type { LoadContainerFn } from '@/lib/controller-helpers';
import {
  type ReportChangedOffer,
  reportChangedOffer,
} from '@/lib/report-changed-offer';
import {
  type ReportFailure,
  reportFailedRequest,
} from '@/lib/report-failed-request';
import {
  type RefusedRequest,
  type ReportRefusal,
  reportRefusedRequest,
} from '@/lib/report-refused-request';
import { ApplicationConflictReasons } from '@/src/application/errors';
import type { Logger } from '@/src/application/ports/logger';
import type { PageRequest } from '@/src/application/ports/operational-alerts';
import { asBrokenReply } from '../shared/broken-reply-error';
import { isOwnFailure } from '../shared/own-failure';
import { refuseUnstorableText } from '../shared/storable-text';
import type { ActionResult } from './action-result';
import { handleError, ok } from './action-result';

export type ActionOptions<TContainer> = {
  loadContainer?: LoadContainerFn<TContainer>;
  logger?: Logger;
  reportChangedOffer?: ReportChangedOffer;
  reportFailure?: ReportFailure;
  reportRefusal?: ReportRefusal;
};

const OWN_REPORTS = {
  reportChangedOffer,
  reportFailure: reportFailedRequest,
  reportRefusal: reportRefusedRequest,
};

export type DepsResolutionSource =
  'injected' | 'default_container' | 'custom_container';

export type ActionExecutionMeta = {
  depsSource: DepsResolutionSource;
};

export type GetDepsFn<TDeps, TContainer> = (
  deps?: TDeps,
  options?: ActionOptions<TContainer>,
) => Promise<TDeps>;

/**
 * What a page or form must send to this action: the type that its input check
 * takes. A browser can still send anything, so the check also runs.
 */
export type RequestOf<TAction extends (input: never) => unknown> =
  Parameters<TAction>[0];

/**
 * A refusal that a correct page can meet carries a reason. Any other means that
 * the page sent something wrong (DEBT-559).
 */
function pageFault(
  request: PageRequest,
  reply: ActionResult<never>,
): RefusedRequest | undefined {
  if (reply.ok || reply.error.code !== 'VALIDATION_ERROR') return undefined;
  const { message, fieldErrors, details } = reply.error;
  return details?.reason
    ? undefined
    : { request, message, fields: Object.keys(fieldErrors ?? {}) };
}

function isChangedOffer(reply: ActionResult<never>): boolean {
  return (
    !reply.ok &&
    reply.error.details?.reason ===
      ApplicationConflictReasons.SubscriptionOfferChanged
  );
}

export function createAction<
  TRequest,
  TInput,
  TOutput,
  TDeps,
  TContainer = unknown,
>(config: {
  /** The request's name in logs and alerts. */
  action: PageRequest;
  schema: ZodType<TInput, TRequest>;
  getDeps: GetDepsFn<TDeps, TContainer>;
  execute: (
    input: TInput,
    deps: TDeps,
    meta: ActionExecutionMeta,
  ) => Promise<TOutput>;
}): (
  input: TRequest,
  deps?: TDeps,
  options?: ActionOptions<TContainer>,
) => Promise<ActionResult<TOutput>> {
  const { action } = config;
  // A request cannot nest deeper than its own schema, so this walk ends.
  const schema = config.schema.superRefine((value, ctx) =>
    refuseUnstorableText(value, ctx),
  );
  return async (input, deps, options) => {
    const depsSource: DepsResolutionSource = deps
      ? 'injected'
      : options?.loadContainer
        ? 'custom_container'
        : 'default_container';
    // A caller with dependencies of its own hands in its own reports as well.
    const reports: Partial<typeof OWN_REPORTS> = {
      ...(depsSource === 'default_container' ? OWN_REPORTS : {}),
      ...options,
    };

    async function fail(error: unknown): Promise<ActionResult<never>> {
      const reply = handleError(error, {
        action,
        ...(options?.logger ? { logger: options.logger } : {}),
      });
      const fault = pageFault(action, reply);
      if (fault) await reports.reportRefusal?.(fault);
      else if (isOwnFailure(error)) await reports.reportFailure?.(action);
      else if (isChangedOffer(reply))
        await reports.reportChangedOffer?.(action);
      return reply;
    }

    const parsed = schema.safeParse(input);
    if (!parsed.success) return fail(parsed.error);

    try {
      const d = await config.getDeps(deps, options);
      const output = await config.execute(parsed.data, d, {
        depsSource,
      });
      return ok(output);
    } catch (error) {
      return fail(asBrokenReply(error));
    }
  };
}
