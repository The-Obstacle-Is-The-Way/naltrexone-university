import type { CommandEnv } from '../lib/command-plan';
import { isLoopbackHostname } from '../lib/loopback-hostname';
import { parseTestDatabaseUrl } from './test-database-url';

// BUG-360: E2E writes to its database, from the shared test user's rows to the
// app's own health probe, and nothing can tell a production database from
// another remote one. So every remote target is refused, with no override.
export type E2ETargetRefusal = { message: string; fix: string };

const FIX =
  "Run E2E through pnpm test:e2e, which supplies this clone's local database and app address (BUG-360).";

// No message repeats a URL, which may carry credentials.
function nonLocalUrlRefusal(
  name: 'DATABASE_URL' | 'NEXT_PUBLIC_APP_URL',
  url: string,
): E2ETargetRefusal | null {
  const parsed =
    name === 'DATABASE_URL' ? parseTestDatabaseUrl(url) : URL.parse(url);
  if (!parsed) {
    return { message: `${name} is not a valid URL.`, fix: FIX };
  }
  const { hostname } = parsed;
  if (isLoopbackHostname(hostname)) return null;
  return {
    message: `${name} targets the non-local host "${hostname}".`,
    fix: FIX,
  };
}

export function e2eDatabaseTargetRefusal(
  databaseUrl: string | undefined,
): E2ETargetRefusal | null {
  if (!databaseUrl?.trim()) {
    return { message: 'DATABASE_URL is not set.', fix: FIX };
  }
  return nonLocalUrlRefusal('DATABASE_URL', databaseUrl);
}

// The app Playwright starts connects to DATABASE_URL, and the suite is sent to
// NEXT_PUBLIC_APP_URL, or to a local default when that is unset.
export function e2eServerTargetRefusal(
  env: CommandEnv,
): E2ETargetRefusal | null {
  const databaseRefusal = e2eDatabaseTargetRefusal(env.DATABASE_URL);
  if (databaseRefusal) return databaseRefusal;
  if (!env.NEXT_PUBLIC_APP_URL) return null;
  return nonLocalUrlRefusal('NEXT_PUBLIC_APP_URL', env.NEXT_PUBLIC_APP_URL);
}
