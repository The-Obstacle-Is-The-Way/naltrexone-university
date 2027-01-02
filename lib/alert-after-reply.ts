import { logger as appLogger } from '@/lib/logger';
import {
  loadContainerOperationalAlerts,
  raiseOperationalAlert,
} from '@/lib/operational-alerts';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type { Logger, LoggerContext } from '@/src/application/ports/logger';
import type {
  OperationalAlertKind,
  OperationalAlerts,
} from '@/src/application/ports/operational-alerts';

export type AfterReplyDeps = {
  runAfterReply: (work: () => Promise<void>) => Promise<void>;
  loadAlerts: () => Promise<OperationalAlerts>;
  logger: Pick<Logger, 'error'>;
};

export const appAfterReplyDeps = {
  async runAfterReply(work) {
    const { after } = await import('next/server');
    after(work);
  },
  loadAlerts: loadContainerOperationalAlerts,
  logger: appLogger,
} satisfies AfterReplyDeps;

/**
 * Does this work toward an alert, and only logs it when that fails: the caller
 * has a reply to give.
 */
export async function withoutFailing(
  logger: Pick<Logger, 'error'>,
  context: LoggerContext,
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch (error) {
    try {
      logger.error(
        { ...context, error: projectSafeErrorDiagnostics(error) },
        'operational_alert_not_handed_over',
      );
    } catch {
      // A log that is broken too must not change the caller's reply either.
    }
  }
}

/** DEBT-559: alerts the owner once whoever sent the request has their reply. */
export function alertAfterReply(
  kind: OperationalAlertKind,
  deps: AfterReplyDeps = appAfterReplyDeps,
): Promise<void> {
  return withoutFailing(deps.logger, { alertKind: kind }, () =>
    deps.runAfterReply(() => raiseOperationalAlert(deps.loadAlerts, kind)),
  );
}
