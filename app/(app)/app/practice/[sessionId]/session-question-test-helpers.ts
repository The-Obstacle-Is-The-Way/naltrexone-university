import type {
  NextQuestion,
  SessionQuestionReply,
  UnavailableSessionQuestion,
} from '@/src/application/use-cases/get-next-question';
import { ok } from '@/tests/test-helpers/ok';

export function sessionQuestionResult(
  item: NextQuestion | UnavailableSessionQuestion,
) {
  if (!item.session)
    throw new Error('A session question needs session metadata');
  return ok<SessionQuestionReply>({
    stage: 'question',
    item: 'unavailable' in item ? item : { ...item, session: item.session },
  });
}
