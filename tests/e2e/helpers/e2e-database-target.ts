import postgres from 'postgres';
import { e2eDatabaseTargetRefusal } from '@/scripts/test-lanes/local-e2e-target';

// BUG-360: E2E setup, resets and evidence helpers write to the shared test
// user's rows, and Playwright can start without `pnpm test:e2e` and read
// DATABASE_URL from .env.local. So every connection the E2E code opens is
// checked here. This is the only E2E code that loads the postgres client, which
// tests/e2e-database-connections.test.ts enforces.
export function connectE2EDatabase(databaseUrl: string): postgres.Sql {
  const refusal = e2eDatabaseTargetRefusal(databaseUrl);
  if (refusal) throw new Error(`${refusal.message} ${refusal.fix}`);
  return postgres(databaseUrl, { max: 1 });
}
