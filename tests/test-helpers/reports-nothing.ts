import type { RefusedRequest } from '@/lib/report-refused-request';

/** Stands in for the report of refused requests where none may be refused. */
export async function reportsNothing(refused: RefusedRequest): Promise<never> {
  throw new Error(`Reported ${refused.request}: ${refused.message}`);
}
