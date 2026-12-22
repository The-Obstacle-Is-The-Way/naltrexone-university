import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectE2EDatabase } from './e2e-database-target';

const REMOTE_URL = 'postgresql://app:hunter2@ep-example.neon.tech/app';
const LOCAL_URL = 'postgresql://postgres:postgres@127.0.0.1:55432/test';

afterEach(() => {
  vi.unstubAllEnvs();
});

// postgres.js connects on the first query, so these clients never connect.
describe('connectE2EDatabase (BUG-360)', () => {
  it('opens one connection to the local database it was given', async () => {
    const sql = connectE2EDatabase(LOCAL_URL);

    expect(sql.options).toMatchObject({
      host: ['127.0.0.1'],
      port: [55432],
      max: 1,
    });
    await sql.end();
  });

  it('refuses a remote database, naming its host but not its credentials', () => {
    const connect = () => connectE2EDatabase(REMOTE_URL);

    expect(connect).toThrow(/non-local host "ep-example\.neon\.tech"/);
    expect(connect).toThrow(/pnpm test:e2e/);
    expect(connect).not.toThrow(/hunter2/);
  });

  it('refuses a remote database even with the retired opt-in set', () => {
    vi.stubEnv('ALLOW_NON_LOCAL_DATABASE_URL', 'true');

    expect(() => connectE2EDatabase(REMOTE_URL)).toThrow(/non-local host/);
  });
});
