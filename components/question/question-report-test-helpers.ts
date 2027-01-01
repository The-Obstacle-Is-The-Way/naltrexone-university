import type { QuestionReportControls } from './hooks/use-question-report';

const ignore = () => undefined;

/** A form nobody has opened. */
export function createQuestionReportControls(
  overrides: Partial<QuestionReportControls> = {},
): QuestionReportControls {
  return {
    isOpen: false,
    formRef: { current: null },
    category: null,
    comment: '',
    status: 'writing',
    setOpen: ignore,
    edit: ignore,
    send: async () => null,
    ...overrides,
  };
}
