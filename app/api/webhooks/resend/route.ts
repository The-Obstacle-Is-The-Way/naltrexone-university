import { alertAfterReply } from '@/lib/alert-after-reply';
import { createContainer } from '@/lib/container';
import { createResendWebhookHandler } from './handler';

export const maxDuration = 30;

// DEBT-414 F07: Resend's delivery and bounce reports for renewal notices.
export const POST = createResendWebhookHandler(() => {
  const container = createContainer();

  return {
    logger: container.logger,
    createRateLimiter: container.createRateLimiter,
    verifyWebhook: container.createResendWebhookVerifier(),
    recordProviderOutcome:
      container.createRecordRenewalNoticeProviderOutcomeUseCase(),
  };
}, alertAfterReply);
