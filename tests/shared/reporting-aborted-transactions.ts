import { getPostgresErrorCode } from '@/src/adapters/repositories/postgres-errors';

// The session or transaction, reporting the SQLSTATE of each transaction or
// savepoint that aborts on it. The repository retries some aborts itself, so
// its callers never see them.
export function reportingAbortedTransactions<Session extends object>(
  session: Session,
  aborted: string[],
): Session {
  return new Proxy(session, {
    get(target, property, receiver) {
      const member: unknown = Reflect.get(target, property, receiver);
      if (property !== 'transaction' || typeof member !== 'function') {
        return member;
      }
      return async (...transactionArguments: unknown[]) => {
        try {
          return await Reflect.apply(member, target, transactionArguments);
        } catch (error) {
          aborted.push(getPostgresErrorCode(error) ?? String(error));
          throw error;
        }
      };
    },
  });
}
