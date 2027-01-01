import type { ShownAnswer } from './shown-answer';

export function selectChoiceIfAllowed(
  input: { isAnswered: boolean; submitResult: ShownAnswer | null },
  setSelectedChoiceId: (choiceId: string) => void,
  choiceId: string,
): boolean {
  if (input.isAnswered) return false;
  if (input.submitResult) return false;
  setSelectedChoiceId(choiceId);
  return true;
}
