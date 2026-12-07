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
const DEV_ALIAS_HOST =
  /^naltrexone-university-git-dev-[a-z0-9-]+\.vercel\.app$/;
const HEALTH_PATH = '/api/health';
// Vercel's login: a 302 to its SSO page, followed by a query. Checked
// 2026-12-03 (docs/architecture/environments.md, "Previews Need a Vercel
// Login"). A login Vercel changes alerts until this is updated.
const LOGIN_STATUS = 302;
const LOGIN_PREFIX = 'https://vercel.com/sso-api?';

function healthUrl(origin: string | undefined): URL | 'unset' | 'malformed' {
  if (!origin) return 'unset';
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    // A parse fallback: an address that does not parse is malformed.
    return 'malformed';
  }
  if (
    url.protocol !== 'https:' ||
    !DEV_ALIAS_HOST.test(url.hostname) ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  )
    return 'malformed';
  return new URL(HEALTH_PATH, url);
}

function isVercelLogin(answer: SignedOutAnswer): boolean {
  return (
    answer.status === LOGIN_STATUS &&
    answer.location !== null &&
    answer.location.startsWith(LOGIN_PREFIX) &&
    answer.location.length > LOGIN_PREFIX.length
  );
}

// Where a redirect led, without its query, which can carry a nonce. A
// redirect to the alias's exact origin (scheme, host and port), absolute or
// relative, keeps only its path, so the configured address reaches the log
// only in a redirect to another origin on its host, such as another port.
function redirectTarget(
  location: string | null,
  requested: URL,
): string | null {
  if (location === null) return null;
  try {
    const url = new URL(location, requested);
    if (url.origin === requested.origin) return url.pathname;
    return `${url.origin}${url.pathname}`;
  } catch {
    // A parse fallback: the log says the address did not parse.
    return 'unparseable';
  }
}

const LOG_MESSAGE = 'Preview login check';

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
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
}): Promise<PreviewLoginOutcome> {
  const url = healthUrl(deps.origin);
  if (!(url instanceof URL)) {
    deps.logger.error({ outcome: 'misconfigured', reason: url }, LOG_MESSAGE);
    await deps.alerts.raise({ kind: 'preview_login_unconfirmed', count: 1 });
    return 'misconfigured';
  }
  let answer: SignedOutAnswer;
  try {
    answer = await deps.reader.read(url);
  } catch (error) {
    if (error instanceof SignedOutReadUnanswered) {
      deps.logger.warn({ outcome: 'unanswered' }, LOG_MESSAGE);
      return 'unanswered';
    }
    // Any other failure is the check's own: left silent, it would stop
    // watching the login without anyone knowing.
    deps.logger.error(
      { outcome: 'failed', error: projectSafeErrorDiagnostics(error) },
      LOG_MESSAGE,
    );
    await deps.alerts.raise({ kind: 'preview_login_unconfirmed', count: 1 });
    return 'failed';
  }
  if (isVercelLogin(answer)) {
    deps.logger.info({ outcome: 'login' }, LOG_MESSAGE);
    return 'login';
  }
  deps.logger.error(
    {
      outcome: 'not_login',
      status: answer.status,
      redirectsTo: redirectTarget(answer.location, url),
    },
    LOG_MESSAGE,
  );
  await deps.alerts.raise({ kind: 'preview_login_unconfirmed', count: 1 });
  return 'not_login';
}
