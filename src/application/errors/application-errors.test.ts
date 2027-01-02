import { describe, expect, it } from 'vitest';
import {
  ApplicationConflictReasons,
  ApplicationError,
  ApplicationErrorCodes,
  isApplicationConflictReason,
  isApplicationError,
  PracticeSessionConflictReasons,
  practiceSessionAlreadyEndedError,
  practiceSessionNotFoundError,
  practiceSessionStateChangedConcurrentlyError,
  RollbackCertainPersistenceError,
  SubscriptionObservationAttemptsExhaustedError,
  SubscriptionUserMissingError,
  UserEmailOwnershipConflictError,
} from './application-errors';

describe('ApplicationErrorCodes', () => {
  it('includes INVALID_WEBHOOK_SIGNATURE', () => {
    expect(ApplicationErrorCodes).toContain('INVALID_WEBHOOK_SIGNATURE');
  });

  it('includes INVALID_WEBHOOK_PAYLOAD', () => {
    expect(ApplicationErrorCodes).toContain('INVALID_WEBHOOK_PAYLOAD');
  });

  it('includes RATE_LIMITED', () => {
    expect(ApplicationErrorCodes).toContain('RATE_LIMITED');
  });
});

describe('ApplicationError', () => {
  it('captures code and message', () => {
    const error = new ApplicationError('NOT_FOUND', 'Question not found');

    expect(error.name).toBe('ApplicationError');
    expect(error._tag).toBe('ApplicationError');
    expect(error.code).toBe('NOT_FOUND');
    expect(error.message).toBe('Question not found');
  });

  // The production build shortens the names of classes, so the log reads this.
  it.each([
    {
      errorClass: RollbackCertainPersistenceError,
      error: new RollbackCertainPersistenceError(),
    },
    {
      errorClass: UserEmailOwnershipConflictError,
      error: new UserEmailOwnershipConflictError('user_other'),
    },
    {
      errorClass: SubscriptionUserMissingError,
      error: new SubscriptionUserMissingError(crypto.randomUUID()),
    },
    {
      errorClass: SubscriptionObservationAttemptsExhaustedError,
      error: new SubscriptionObservationAttemptsExhaustedError(3),
    },
  ])('$errorClass.name carries its name as text', ({ errorClass, error }) => {
    expect(error.name).toBe(errorClass.name);
  });

  it('preserves fieldErrors when provided', () => {
    const error = new ApplicationError('VALIDATION_ERROR', 'Invalid input', {
      email: ['Required'],
    });

    expect(error.fieldErrors).toEqual({ email: ['Required'] });
  });

  it('preserves cause when provided', () => {
    const cause = new Error('db down');
    const error = new ApplicationError('INTERNAL_ERROR', 'Boom', undefined, {
      cause,
    });

    expect((error as Error).cause).toBe(cause);
  });

  it('preserves explicit client-facing details when provided', () => {
    const error = new ApplicationError('CONFLICT', 'Conflict', undefined, {
      details: {
        reason: ApplicationConflictReasons.StateChangedConcurrently,
      },
    });

    expect(error.details).toEqual({
      reason: ApplicationConflictReasons.StateChangedConcurrently,
    });
  });

  it('accepts application-wide conflict reasons including idempotency wait timeouts', () => {
    expect(
      isApplicationConflictReason(
        ApplicationConflictReasons.StateChangedConcurrently,
      ),
    ).toBe(true);
    expect(
      isApplicationConflictReason(
        ApplicationConflictReasons.ConcurrentRequestInProgress,
      ),
    ).toBe(true);
    expect(isApplicationConflictReason('unknown_reason')).toBe(false);
  });

  it('recognizes user email ownership conflicts without exposing identity metadata', () => {
    expect(ApplicationConflictReasons).toMatchObject({
      UserEmailOwnedByAnotherIdentity: 'user_email_owned_by_another_identity',
    });
    expect(
      isApplicationConflictReason('user_email_owned_by_another_identity'),
    ).toBe(true);
  });

  it('creates a structured already-ended practice-session conflict', () => {
    const error = practiceSessionAlreadyEndedError();

    expect(error).toMatchObject({
      code: 'CONFLICT',
      message: 'Practice session already ended',
      details: {
        reason: PracticeSessionConflictReasons.AlreadyEnded,
      },
    });
  });

  it('names a missing practice session, which a missing question does not', () => {
    const error = practiceSessionNotFoundError();

    expect(error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Practice session not found',
      details: { reason: 'practice_session_not_found' },
    });
    expect(isApplicationConflictReason(error.details?.reason)).toBe(true);
  });

  it('creates a structured concurrent practice-session state conflict with an optional cause', () => {
    const cause = new Error('serialization failure');
    const error = practiceSessionStateChangedConcurrentlyError({ cause });

    expect(error).toMatchObject({
      code: 'CONFLICT',
      message: 'Practice session state changed concurrently; please retry.',
      details: {
        reason: PracticeSessionConflictReasons.StateChangedConcurrently,
      },
    });
    expect((error as Error).cause).toBe(cause);
  });
});

describe('isApplicationError', () => {
  it('returns true for ApplicationError instances', () => {
    expect(
      isApplicationError(new ApplicationError('CONFLICT', 'Conflict')),
    ).toBe(true);
  });

  it('returns false for non-ApplicationError values', () => {
    expect(isApplicationError(new Error('nope'))).toBe(false);
  });
});
