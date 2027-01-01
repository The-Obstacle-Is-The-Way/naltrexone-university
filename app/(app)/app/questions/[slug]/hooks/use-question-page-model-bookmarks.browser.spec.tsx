import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { GetBookmarkStatusOutput } from '@/src/application/ports/bookmarks';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { ok } from '@/tests/test-helpers/ok';

import {
  getBookmarkStatus,
  getPreviousAttempt,
  getQuestionBySlug,
  getQuestionPageQuestionIdForSlug,
  Probe,
  QUESTION_PAGE_ATTEMPT_1_ID,
  QUESTION_PAGE_CHOICE_1_ID,
  QUESTION_PAGE_QUESTION_1_ID,
  QUESTION_PAGE_QUESTION_2_ID,
  setBookmark,
  setupQuestionPageModelBrowserSpec,
} from './use-question-page-model-test-helpers';

setupQuestionPageModelBrowserSpec();

describe('useQuestionPageModel (browser)', () => {
  it('loads bookmark state for the current review question', async () => {
    getQuestionBySlug.mockResolvedValue(
      ok({
        questionId: QUESTION_PAGE_QUESTION_1_ID,
        slug: 'q-1',
        stemMd: 'Stem',
        difficulty: 'easy',
        availability: 'available',
        superseded: false,
        answerKeyChanged: false,
        review: { attemptId: QUESTION_PAGE_ATTEMPT_1_ID },
        choices: [
          { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
        ],
      }),
    );
    getPreviousAttempt.mockResolvedValue(
      ok({
        kind: 'attempt',
        sessionMode: null,
        attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
        selectedChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        isOmitted: false,
        isCorrect: true,
        correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
        answeredAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    getBookmarkStatus.mockResolvedValue(ok({ bookmarked: true }));

    const screen = await render(<Probe mode="review" />);

    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('idle');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');
    expect(getBookmarkStatus).toHaveBeenCalledWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
    });
  });

  it('keeps bookmark state unhydrated until the bookmark lookup resolves', async () => {
    getQuestionBySlug.mockResolvedValue(
      ok({
        questionId: QUESTION_PAGE_QUESTION_1_ID,
        slug: 'q-1',
        stemMd: 'Stem',
        difficulty: 'easy',
        availability: 'available',
        superseded: false,
        answerKeyChanged: false,
        review: { attemptId: QUESTION_PAGE_ATTEMPT_1_ID },
        choices: [
          { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
        ],
      }),
    );
    getPreviousAttempt.mockResolvedValue(
      ok({
        kind: 'attempt',
        sessionMode: null,
        attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
        selectedChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        isOmitted: false,
        isCorrect: true,
        correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
        answeredAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    const deferred = createDeferred<ActionResult<GetBookmarkStatusOutput>>();
    getBookmarkStatus.mockReturnValue(deferred.promise);

    const screen = await render(<Probe mode="review" />);

    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('loading');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('false');

    deferred.resolve(ok({ bookmarked: true }));
    await deferred.promise;

    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('idle');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('true');
  });

  it('toggles bookmark state for the current review question', async () => {
    getQuestionBySlug.mockResolvedValue(
      ok({
        questionId: QUESTION_PAGE_QUESTION_1_ID,
        slug: 'q-1',
        stemMd: 'Stem',
        difficulty: 'easy',
        availability: 'available',
        superseded: false,
        answerKeyChanged: false,
        review: { attemptId: QUESTION_PAGE_ATTEMPT_1_ID },
        choices: [
          { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
        ],
      }),
    );
    getPreviousAttempt.mockResolvedValue(
      ok({
        kind: 'attempt',
        sessionMode: null,
        attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
        selectedChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        isOmitted: false,
        isCorrect: true,
        correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
        answeredAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    setBookmark.mockResolvedValue(ok({ bookmarked: true }));

    const screen = await render(<Probe mode="review" />);

    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('false');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');

    await screen.getByTestId('trigger-toggle-bookmark').click();

    await expect.poll(() => setBookmark.mock.calls.length).toBe(1);
    expect(setBookmark).toHaveBeenCalledWith({
      questionId: QUESTION_PAGE_QUESTION_1_ID,
      bookmarked: true,
      idempotencyKey: expect.any(String),
    });
    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('idle');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');
    await expect
      .element(screen.getByTestId('is-bookmarked'))
      .toMatchTextContent('true');
  });

  it('reports saving state while a bookmark toggle is in flight', async () => {
    getQuestionBySlug.mockResolvedValue(
      ok({
        questionId: QUESTION_PAGE_QUESTION_1_ID,
        slug: 'q-1',
        stemMd: 'Stem',
        difficulty: 'easy',
        availability: 'available',
        superseded: false,
        answerKeyChanged: false,
        review: { attemptId: QUESTION_PAGE_ATTEMPT_1_ID },
        choices: [
          { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
        ],
      }),
    );
    getPreviousAttempt.mockResolvedValue(
      ok({
        kind: 'attempt',
        sessionMode: null,
        attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
        selectedChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        isOmitted: false,
        isCorrect: true,
        correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
        answeredAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    const deferred = createDeferred<ActionResult<{ bookmarked: boolean }>>();
    setBookmark.mockReturnValue(deferred.promise);

    const screen = await render(<Probe mode="review" />);

    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');

    await screen.getByTestId('trigger-toggle-bookmark').click();

    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('saving');

    deferred.resolve(ok({ bookmarked: true }));
    await deferred.promise;

    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('idle');
  });

  it('uses a different bookmark idempotency key after moving to a different review question following a failed toggle', async () => {
    getQuestionBySlug.mockImplementation(async (input: unknown) => {
      const slug = (input as { slug: string }).slug;
      return ok({
        questionId: getQuestionPageQuestionIdForSlug(slug),
        slug,
        stemMd: 'Stem',
        difficulty: 'easy',
        availability: 'available',
        superseded: false,
        answerKeyChanged: false,
        review: { attemptId: QUESTION_PAGE_ATTEMPT_1_ID },
        choices: [
          { id: QUESTION_PAGE_CHOICE_1_ID, label: 'A', textMd: 'Choice A' },
        ],
      });
    });
    getPreviousAttempt.mockResolvedValue(
      ok({
        kind: 'attempt',
        sessionMode: null,
        attemptId: QUESTION_PAGE_ATTEMPT_1_ID,
        selectedChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        isOmitted: false,
        isCorrect: true,
        correctChoiceId: QUESTION_PAGE_CHOICE_1_ID,
        explanationMd: 'Because.',
        referenceMd: null,
        choiceExplanations: [],
        answeredAt: '2026-02-01T00:00:00.000Z',
      }),
    );
    setBookmark
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'INTERNAL_ERROR', message: 'Boom' },
      })
      .mockResolvedValueOnce(ok({ bookmarked: true }));

    function Wrapper() {
      const [slug, setSlug] = useState('q-1');

      return (
        <>
          <Probe slug={slug} mode="review" />
          <button
            type="button"
            data-testid="set-slug-q-2"
            onClick={() => setSlug('q-2')}
          >
            Set slug q-2
          </button>
        </>
      );
    }

    const screen = await render(<Wrapper />);

    await expect
      .element(screen.getByTestId('question-slug'))
      .toMatchTextContent('q-1');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');

    await screen.getByTestId('trigger-toggle-bookmark').click();

    await expect.poll(() => setBookmark.mock.calls.length).toBe(1);
    const firstInput = setBookmark.mock.calls[0]?.[0] as {
      idempotencyKey: string;
      questionId: string;
      bookmarked: boolean;
    };

    await expect
      .element(screen.getByTestId('bookmark-status'))
      .toMatchTextContent('error');

    await screen.getByTestId('set-slug-q-2').click();
    await expect
      .element(screen.getByTestId('question-slug'))
      .toMatchTextContent('q-2');
    await expect
      .element(screen.getByTestId('is-bookmark-hydrated'))
      .toMatchTextContent('true');

    await screen.getByTestId('trigger-toggle-bookmark').click();

    await expect.poll(() => setBookmark.mock.calls.length).toBe(2);
    const secondInput = setBookmark.mock.calls[1]?.[0] as {
      idempotencyKey: string;
      questionId: string;
      bookmarked: boolean;
    };

    expect(firstInput.questionId).toBe(QUESTION_PAGE_QUESTION_1_ID);
    expect(firstInput.bookmarked).toBe(true);
    expect(secondInput.questionId).toBe(QUESTION_PAGE_QUESTION_2_ID);
    expect(secondInput.bookmarked).toBe(true);
    expect(secondInput.idempotencyKey).not.toBe(firstInput.idempotencyKey);
  });
});
