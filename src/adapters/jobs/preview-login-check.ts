import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type { Logger, OperationalAlerts } from '@/src/application/ports';

/** An answer to a request sent signed out, its redirect not followed. */
export type SignedOutAnswer = { status: number; location: string | null };

/** A request that got no answer: a timeout or a network failure. */
export class SignedOutReadUnanswered extends Error {
  override readonly name = 'SignedOutReadUnanswered';
  constructor() {
    super('Signed-out read got no answer');
  }
}

/**
 * Reads an address as a stranger does: no cookies, no credentials, and no
 * redirect followed. `read` rejects with `SignedOutReadUnanswered` when the
 * request gets no answer.
 */
export type SignedOutReader = {
  read: (url: URL) => Promise<SignedOutAnswer>;
};

export type PreviewLoginOutcome =
  | 'login'
  | 'not_login'
  | 'misconfigured'
  | 'unanswered'
  | 'failed';

// The `dev` branch alias, `naltrexone-university-git-dev-<scope>.vercel.app`.
// The tree does not hold the scope, so the address comes from Production's
// PREVIEW_LOGIN_CHECK_ORIGIN.
const DEV_ALIAS_ORIGIN =
  /^https:\/\/(naltrexone-university-git-dev-[a-z0-9-]*[a-z0-9])\.vercel\.app\/?$/i;
const MAX_DNS_LABEL_LENGTH = 63;
const HEALTH_PATH = '/api/health';
// Vercel's login: a 302 to its SSO page, followed by a query. Checked
// 2026-12-03 (docs/architecture/environments.md, "Previews Need a Vercel
// Login"). A login Vercel changes alerts until this is updated.
const LOGIN_STATUS = 302;
const LOGIN_PREFIX = 'https://vercel.com/sso-api?';

function healthUrl(origin: string | undefined): URL | 'unset' | 'malformed' {
  if (!origin) return 'unset';
  // Check the supplied text before URL normalizes ports and path segments.
  const label = DEV_ALIAS_ORIGIN.exec(origin)?.[1];
  if (!label || label.length > MAX_DNS_LABEL_LENGTH) return 'malformed';
  return new URL(HEALTH_PATH, origin);
}

function isVercelLogin(answer: SignedOutAnswer): boolean {
  return (
    answer.status === LOGIN_STATUS &&
    answer.location !== null &&
    answer.location.startsWith(LOGIN_PREFIX) &&
    answer.location.length > LOGIN_PREFIX.length &&
    answer.location[LOGIN_PREFIX.length] !== '#'
  );
}

// Both hostnames and paths may contain sensitive data.
function redirectTarget(
  location: string | null,
  requested: URL,
): string | null {
  if (location === null) return null;
  try {
    const url = new URL(location, requested);
    if (url.hostname === requested.hostname) return 'preview';
    return url.origin === 'https://vercel.com' ? 'vercel' : 'other';
  } catch {
    // A parse fallback: the log says the address did not parse.
    return 'unparseable';
  }
}

type CheckLogger = Pick<Logger, 'info' | 'warn' | 'error'>;

function logOutcome(
  logger: CheckLogger,
  level: keyof CheckLogger,
  context: { outcome: PreviewLoginOutcome } & Record<string, unknown>,
): void {
  try {
    logger[level](context, 'Preview login check');
  } catch {
    // A failed log write must allow the alert and the renewal job to continue.
  }
}

/**
 * DEBT-542: every preview shares one database, which holds the real question
 * bank, and only Vercel Authentication keeps a stranger out of it. Nothing
 * else notices the setting turned off, so the renewal job asks the `dev`
 * alias for its health route signed out each day. Only Vercel's login passes:
 * any other answer, and an unset or malformed address, raises
 * `preview_login_unconfirmed`, which only the owner learns the kind of. A
 * request that gets no answer (a timeout or a network failure) is logged and
 * raises nothing: a preview unreachable for days is the one silent case. A
 * read that fails any other way alerts too. The outcome is logged on every
 * run, since a cron run's response cannot be read in production. It never
 * throws: the renewal job it runs in must not fail because of it.
 */
export async function checkPreviewLogin(deps: {
  origin: string | undefined;
  reader: SignedOutReader;
  alerts: OperationalAlerts;
  logger: CheckLogger;
}): Promise<PreviewLoginOutcome> {
  const url = healthUrl(deps.origin);
  if (!(url instanceof URL)) {
    logOutcome(deps.logger, 'error', { outcome: 'misconfigured', reason: url });
    await deps.alerts.raise({ kind: 'preview_login_unconfirmed', count: 1 });
    return 'misconfigured';
  }
  let answer: SignedOutAnswer;
  try {
    answer = await deps.reader.read(url);
  } catch (error) {
    if (error instanceof SignedOutReadUnanswered) {
      logOutcome(deps.logger, 'warn', { outcome: 'unanswered' });
      return 'unanswered';
    }
    // Any other failure is the check's own: left silent, it would stop
    // watching the login without anyone knowing.
    logOutcome(deps.logger, 'error', {
      outcome: 'failed',
      error: projectSafeErrorDiagnostics(error),
    });
    await deps.alerts.raise({ kind: 'preview_login_unconfirmed', count: 1 });
    return 'failed';
  }
  if (isVercelLogin(answer)) {
    logOutcome(deps.logger, 'info', { outcome: 'login' });
    return 'login';
  }
  logOutcome(deps.logger, 'error', {
    outcome: 'not_login',
    status: answer.status,
    redirectsTo: redirectTarget(answer.location, url),
  });
  await deps.alerts.raise({ kind: 'preview_login_unconfirmed', count: 1 });
  return 'not_login';
}
