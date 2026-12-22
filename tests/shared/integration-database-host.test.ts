import { describe, expect, it } from 'vitest';
import { integrationDatabaseHostProblem } from './integration-database-host';

describe('integration database host check', () => {
  it.each(['127.0.0.1', 'localhost'])(
    'accepts the loopback host %s',
    (host) => {
      expect(integrationDatabaseHostProblem(host)).toBeUndefined();
    },
  );

  it('refuses a remote host', () => {
    expect(integrationDatabaseHostProblem('db.example.com')).toMatch(
      /non-local DATABASE_URL host "db\.example\.com"/,
    );
  });

  it('refuses IPv6 loopback for the driver limit, not as non-local', () => {
    const problem = integrationDatabaseHostProblem('[::1]');
    expect(problem).toMatch(/127\.0\.0\.1/);
    expect(problem).not.toMatch(/non-local/);
  });
});
