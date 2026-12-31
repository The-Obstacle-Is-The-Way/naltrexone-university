import type {
  QuestionRepository,
  QuestionRevisionBinding,
  SessionQuestionOutline,
} from '@/src/application/ports/repositories';

// A session holds each question once, so a question id identifies its item.
export async function fetchSessionQuestionOutlinesById(
  repo: QuestionRepository,
  items: readonly QuestionRevisionBinding[],
): Promise<ReadonlyMap<string, SessionQuestionOutline>> {
  const outlines = await repo.findOutlinesForSession(items);
  return new Map(outlines.map((outline) => [outline.id, outline]));
}
