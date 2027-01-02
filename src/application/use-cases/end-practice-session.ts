import {
  ApplicationError,
  practiceSessionAlreadyEndedError,
  practiceSessionNotFoundError,
} from '../errors';
import type {
  PracticeSessionRepository,
  QuestionRepository,
} from '../ports/repositories';
import {
  type PracticeSessionSummary,
  summarizePracticeSession,
} from './practice-session-summary';

export type EndPracticeSessionInput = {
  userId: string;
  sessionId: string;
};

export type EndPracticeSessionOutput = PracticeSessionSummary;

export class EndPracticeSessionUseCase {
  constructor(
    private readonly sessions: PracticeSessionRepository,
    private readonly questions: QuestionRepository,
  ) {}

  async execute(
    input: EndPracticeSessionInput,
  ): Promise<EndPracticeSessionOutput> {
    const existing = await this.sessions.findByIdAndUserId(
      input.sessionId,
      input.userId,
    );
    if (!existing) {
      throw practiceSessionNotFoundError();
    }
    if (existing.endedAt) {
      throw practiceSessionAlreadyEndedError();
    }
    if (existing.mode === 'exam') {
      throw new ApplicationError(
        'VALIDATION_ERROR',
        'Active exam sessions must be finalized or discarded, not ended',
      );
    }

    const session = await this.sessions.end(input.sessionId, input.userId);

    const endedAt = session.endedAt;
    if (!endedAt) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Practice session did not end',
      );
    }

    return summarizePracticeSession(this.questions, session, endedAt);
  }
}
