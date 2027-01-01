import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { QuestionFeedbackCategory } from '@/src/domain/value-objects';

export type QuestionReportSubmitInput = {
  category: QuestionFeedbackCategory;
  comment: string | null;
};

type QuestionReport<TQuestion> = {
  /** The answer on the page when the learner started writing. */
  about: TQuestion;
  category: QuestionFeedbackCategory | null;
  comment: string;
  status: 'writing' | 'sending' | 'failed';
};

type QuestionReports<TQuestion> = {
  /** The question whose form is open. */
  openId: string | null;
  byQuestion: ReadonlyMap<string, QuestionReport<TQuestion>>;
};

type QuestionReportEdit = Partial<
  Pick<QuestionReport<unknown>, 'category' | 'comment'>
>;

export type UseQuestionReportInput<TQuestion> = {
  question: TQuestion | null;
  submit: (
    about: TQuestion,
    report: QuestionReportSubmitInput,
  ) => Promise<boolean>;
  isMounted: () => boolean;
};

export type QuestionReportControls = {
  isOpen: boolean;
  formRef: RefObject<HTMLFormElement | null>;
  category: QuestionFeedbackCategory | null;
  comment: string;
  status: QuestionReport<unknown>['status'];
  /**
   * Closing is the learner's choice, and drops what they entered. A report that
   * is being sent stays until its reply.
   */
  setOpen: (open: boolean) => void;
  edit: (change: QuestionReportEdit) => void;
  /** The news to tell the learner, or null. The form itself shows a failure. */
  send: () => Promise<'sent' | 'failed' | null>;
};

/**
 * What the learner is reporting, one report for each question. The page holds
 * this, not the form: a page takes its form away while it reads its question
 * again, for example when the learner comes back to it (BUG-409).
 */
export function useQuestionReport<TQuestion extends { questionId: string }>({
  question,
  submit,
  isMounted,
}: UseQuestionReportInput<TQuestion>): QuestionReportControls {
  const questionId = question?.questionId ?? null;
  const [reports, setReports] = useState<QuestionReports<TQuestion>>(() => ({
    openId: null,
    byQuestion: new Map(),
  }));
  // Null while the page has taken its form away.
  const formRef = useRef<HTMLFormElement>(null);
  // A reply needs the latest reports, whatever React has shown.
  const latestRef = useRef(reports);
  const update = useCallback((change: Partial<QuestionReports<TQuestion>>) => {
    latestRef.current = { ...latestRef.current, ...change };
    setReports(latestRef.current);
  }, []);
  const setReport = useCallback(
    (id: string, report: QuestionReport<TQuestion> | null) => {
      const byQuestion = new Map(latestRef.current.byQuestion);
      if (report) byQuestion.set(id, report);
      else byQuestion.delete(id);
      update({ byQuestion });
    },
    [update],
  );

  // Without its question the form closes. What was entered waits for a return.
  useEffect(() => {
    const { openId } = latestRef.current;
    if (openId !== null && openId !== questionId) update({ openId: null });
  }, [questionId, update]);

  const setOpen = useCallback(
    (open: boolean) => {
      if (!questionId) return;
      const report = latestRef.current.byQuestion.get(questionId);
      if (!open && report?.status !== 'sending') setReport(questionId, null);
      update({ openId: open ? questionId : null });
    },
    [questionId, setReport, update],
  );

  const edit = useCallback(
    (change: QuestionReportEdit) => {
      if (!question) return;
      const report = latestRef.current.byQuestion.get(question.questionId) ?? {
        about: question,
        category: null,
        comment: '',
        status: 'writing',
      };
      setReport(question.questionId, { ...report, ...change });
    },
    [question, setReport],
  );

  const send = useCallback(async () => {
    const report = questionId
      ? latestRef.current.byQuestion.get(questionId)
      : undefined;
    if (!questionId || !report?.category || report.status === 'sending')
      return null;

    setReport(questionId, { ...report, status: 'sending' });
    let wasSent = false;
    try {
      wasSent = await submit(report.about, {
        category: report.category,
        comment: report.comment.trim() || null,
      });
    } catch {
      // `submit` reports its own errors. The learner sees that it failed, and
      // can send it again.
    }

    setReport(questionId, wasSent ? null : { ...report, status: 'failed' });
    const { openId } = latestRef.current;
    if (wasSent && openId === questionId) update({ openId: null });

    const isOnScreen = isMounted();
    if (!wasSent)
      return isOnScreen && openId === questionId && formRef.current
        ? null
        : 'failed';
    // On another page, or over the form of another question, the thanks would
    // seem to be for something else.
    return isOnScreen && (openId === null || openId === questionId)
      ? 'sent'
      : null;
  }, [questionId, submit, isMounted, setReport, update]);

  const report = questionId ? reports.byQuestion.get(questionId) : undefined;
  return {
    isOpen: questionId !== null && reports.openId === questionId,
    formRef,
    category: report?.category ?? null,
    comment: report?.comment ?? '',
    status: report?.status ?? 'writing',
    setOpen,
    edit,
    send,
  };
}
