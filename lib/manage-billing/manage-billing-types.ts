import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { createPortalSession } from '@/src/adapters/controllers/billing-controller';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import type { Logger } from '@/src/application/ports/logger';

export type RedirectFn = (url: string) => never;

export type CreatePortalSessionInput = RequestOf<typeof createPortalSession>;

export type CreatePortalSessionFn = (
  input: CreatePortalSessionInput,
) => Promise<ActionResult<{ url: string }>>;

export type ManageBillingLogger = Pick<Logger, 'error'>;

export type ManageBillingRedirects = {
  failure: string;
  unauthenticated?: string;
};
