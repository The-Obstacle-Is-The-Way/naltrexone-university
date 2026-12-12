import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { DrizzleRateLimiter } from '@/src/adapters/gateways/drizzle-rate-limiter';
import { createHealthHandler } from './handler';

export const maxDuration = 10;

const handler = createHealthHandler({
  db,
  logger,
  rateLimiter: new DrizzleRateLimiter(db, () => new Date(), logger),
});

export async function GET(req: Request) {
  return handler.GET(req);
}

export async function POST(req: Request) {
  return handler.POST(req);
}
