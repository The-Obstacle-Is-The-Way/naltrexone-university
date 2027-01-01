import type { QuestionReportControls } from './use-question-report';

const ignore = () => undefined;

/** A form nobody has opened. */
export function createQuestionReportControls(
  overrides: Partial<QuestionReportControls> = {},
): QuestionReportControls {
  return {
    isOpen: false,
    category: null,
    comment: '',
    status: 'writing',
    setOpen: ignore,
    edit: ignore,
    send: async () => null,
    ...overrides,
  };
}
