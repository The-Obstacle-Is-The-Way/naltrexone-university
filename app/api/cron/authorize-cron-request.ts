import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { validateHeaderSecret } from '@/src/adapters/shared/header-secret';
import { HTTP_UNAUTHORIZED } from '@/src/adapters/shared/http-status';
import type { Logger } from '@/src/application/ports';

type AuthorizationTokenResult =
  | { ok: true; token: string }
  | {
      ok: false;
      reason: 'missing_authorization_header' | 'malformed_authorization_header';
    };

// Everything after the first space is the token, so text after the secret
// fails the comparison instead of being dropped.
function getAuthorizationToken(req: Request): AuthorizationTokenResult {
  const header = req.headers.get('authorization');
  if (!header) {
    return { ok: false, reason: 'missing_authorization_header' };
  }
  const separatorIndex = header.indexOf(' ');
  if (separatorIndex < 0) {
    return { ok: false, reason: 'malformed_authorization_header' };
  }
  const scheme = header.slice(0, separatorIndex);
  const token = header.slice(separatorIndex + 1);
  if (scheme !== 'Bearer' || !token) {
    return { ok: false, reason: 'malformed_authorization_header' };
  }
  return { ok: true, token };
}

function isValidCronToken(token: string, secret: string): boolean {
  const tokenHash = createHash('sha256').update(token).digest();
  const secretHash = createHash('sha256').update(secret).digest();
  return timingSafeEqual(tokenHash, secretHash);
}

function unauthorized(): NextResponse {
  return NextResponse.json(
    { error: 'Unauthorized' },
    { status: HTTP_UNAUTHORIZED },
  );
}

/**
 * The cron routes' one authorization (DEBT-528 step 2): Vercel Cron sends
 * `Authorization: Bearer <CRON_SECRET>`. Returns the 401 to answer with, or
 * null when the request may run. Every refusal has the same body, so a caller
 * cannot tell an unset secret from a wrong token; the log says which.
 */
export function authorizeCronRequest(input: {
  req: Request;
  route: string;
  cronSecret: string | undefined;
  logger: Pick<Logger, 'warn' | 'error'>;
}): NextResponse | null {
  const { route, cronSecret, logger } = input;
  const authorization = getAuthorizationToken(input.req);
  if (!authorization.ok) {
    logger.warn(
      { route, reason: authorization.reason },
      'Unauthorized cron request',
    );
    return unauthorized();
  }

  if (!cronSecret) {
    logger.error({ route }, 'CRON_SECRET is not configured');
    return unauthorized();
  }
  if (!validateHeaderSecret('CRON_SECRET', cronSecret).ok) {
    logger.error({ route }, 'CRON_SECRET is not header-safe');
    return unauthorized();
  }
  if (!isValidCronToken(authorization.token, cronSecret)) {
    logger.warn(
      { route, reason: 'invalid_token' },
      'Unauthorized cron request',
    );
    return unauthorized();
  }

  return null;
}
