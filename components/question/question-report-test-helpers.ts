import type { QuestionReportControls } from './use-question-report';

/** A form nobody has opened. */
export function createQuestionReportControls(
  overrides: Partial<QuestionReportControls> = {},
): QuestionReportControls {
  return {
    isOpen: false,
    category: null,
    comment: '',
    isSending: false,
    setOpen: () => undefined,
    edit: () => undefined,
    send: async () => 'dropped',
    ...overrides,
  };
}
