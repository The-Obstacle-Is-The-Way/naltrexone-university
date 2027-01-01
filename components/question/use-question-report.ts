import { useCallback, useEffect, useRef, useState } from 'react';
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
  isSending: boolean;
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
  category: QuestionFeedbackCategory | null;
  comment: string;
  isSending: boolean;
  /** Closing is the learner's choice, and drops what they entered. */
  setOpen: (open: boolean) => void;
  edit: (change: QuestionReportEdit) => void;
  /** `dropped`: they closed the form or left the page, so tell them nothing. */
  send: () => Promise<'sent' | 'failed' | 'dropped'>;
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
  const [openQuestionId, setOpenQuestionId] = useState<string | null>(null);
  const [reports, setReports] = useState<
    ReadonlyMap<string, QuestionReport<TQuestion>>
  >(() => new Map());
  // A reply compares its report with the latest one, whatever React has shown.
  const latestReportsRef = useRef(reports);
  const setReport = useCallback(
    (id: string, report: QuestionReport<TQuestion> | null) => {
      const next = new Map(latestReportsRef.current);
      if (report) next.set(id, report);
      else next.delete(id);
      latestReportsRef.current = next;
      setReports(next);
    },
    [],
  );

  // Without its question the form closes. What was entered waits for a return.
  useEffect(() => {
    setOpenQuestionId((openId) => (openId === questionId ? openId : null));
  }, [questionId]);

  const setOpen = useCallback(
    (open: boolean) => {
      if (!questionId) return;
      if (!open) setReport(questionId, null);
      setOpenQuestionId(open ? questionId : null);
    },
    [questionId, setReport],
  );

  const edit = useCallback(
    (change: QuestionReportEdit) => {
      if (!question) return;
      const report = latestReportsRef.current.get(question.questionId) ?? {
        about: question,
        category: null,
        comment: '',
        isSending: false,
      };
      setReport(question.questionId, { ...report, ...change });
    },
    [question, setReport],
  );

  const send = useCallback(async () => {
    const report = questionId
      ? latestReportsRef.current.get(questionId)
      : undefined;
    if (!questionId || !report?.category || report.isSending) return 'dropped';

    const sending = { ...report, isSending: true };
    setReport(questionId, sending);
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

    // They closed this report, and perhaps started another.
    if (latestReportsRef.current.get(questionId) !== sending) return 'dropped';
    if (wasSent) {
      setReport(questionId, null);
      setOpenQuestionId((openId) => (openId === questionId ? null : openId));
    } else {
      setReport(questionId, report);
    }
    if (!isMounted()) return 'dropped';
    return wasSent ? 'sent' : 'failed';
  }, [questionId, submit, isMounted, setReport]);

  const report = questionId ? reports.get(questionId) : undefined;
  return {
    isOpen: questionId !== null && openQuestionId === questionId,
    category: report?.category ?? null,
    comment: report?.comment ?? '',
    isSending: report?.isSending ?? false,
    setOpen,
    edit,
    send,
  };
}
