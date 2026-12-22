// postgres.js looks for a list of hosts after the first @ and before / or ?.
// URL takes the last @ and stops at # too. Require a Postgres authority both
// read the same way before either lane checks the hostname (BUG-360).
const POSTGRES_AUTHORITY =
  /^postgres(?:ql)?:\/\/(?:[^@/?#]*@)?[^@/?#]+(?:[/?]|$)/i;

export function parseTestDatabaseUrl(value: string): URL | null {
  if (!POSTGRES_AUTHORITY.test(value.trim())) return null;
  return URL.parse(value);
}
