import type { ReactElement } from 'react';
import { render } from 'vitest-browser-react';
import { createChoice, createQuestion } from '@/src/domain/test-helpers';
import { PageShell } from './page-shell-test-helpers';

const CHOICE_TEXTS = ['Naltrexone', 'Methadone'];

/** A question whose first choice is right. Its stem names it on the page. */
export function questionWithStem(stemMd: string) {
  const id = crypto.randomUUID();
  return createQuestion({
    id,
    slug: id,
    stemMd,
    explanationMd: `Why: ${stemMd}`,
    choices: CHOICE_TEXTS.map((textMd, index) =>
      createChoice({
        id: crypto.randomUUID(),
        questionId: id,
        textMd,
        isCorrect: index === 0,
        sortOrder: index + 1,
      }),
    ),
  });
}

/** Opens a signed-in page, with what a learner finds and presses there. */
export async function openPage(page: ReactElement) {
  const screen = await render(page, { wrapper: PageShell });
  const choice = (name: string) => screen.getByRole('radio', { name });
  return {
    screen,
    button: (name: string) => screen.getByRole('button', { name, exact: true }),
    rightChoice: choice('Naltrexone'),
    wrongChoice: choice('Methadone'),
  };
}
