import type { PageRequest } from '@/src/application/ports/operational-alerts';
import { alertAfterReply } from './alert-after-reply';

export type ReportFailure = (request: PageRequest) => Promise<void>;

/**
 * DEBT-559: a request of one of our pages or forms failed, and the fault is
 * ours. So the owner hears of the first one, whoever sent it. The log already
 * has its line.
 */
export const reportFailedRequest: ReportFailure = (request) =>
  alertAfterReply(`page_request_failed.${request}`);
