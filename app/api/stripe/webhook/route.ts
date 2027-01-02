import { alertAfterReply } from '@/lib/alert-after-reply';
import { createRequestContainer } from '@/lib/container';
import { processStripeWebhook } from '@/src/adapters/controllers/stripe-webhook-controller';
import { createWebhookHandler } from './handler';

export const maxDuration = 30;

export const POST = createWebhookHandler(
  () => createRequestContainer(),
  processStripeWebhook,
  alertAfterReply,
);
