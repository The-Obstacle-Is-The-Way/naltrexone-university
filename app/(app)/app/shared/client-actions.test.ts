import { describe, expectTypeOf, it } from 'vitest';
import type * as billing from '@/src/adapters/controllers/billing-controller';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import type * as review from '@/src/adapters/controllers/review-controller';
import type { QuickPracticeStatusCountFilters } from '../practice/hooks/use-quick-practice-status-counts';
import type { AvailableQuestionsCountFilters } from '../practice/practice-page-available-count';
import type * as clientActions from './client-actions';

type Requests = typeof clientActions & typeof billing & typeof review;
type Fields<Name extends keyof Requests> = RequestOf<Requests[Name]>;

/** True when a value of an unknown type is somewhere in it, at any depth. */
type HidesAType<Value> = unknown extends Value
  ? true
  : Value extends Date | string | number | boolean | null | undefined
    ? never
    : Value extends readonly (infer Item)[]
      ? HidesAType<Item>
      : { [Part in keyof Value]-?: HidesAType<Value[Part]> }[keyof Value];

// Each request takes its type from the server's own input check. Code that
// leaves out a field that is always required, or sends a value of another type,
// does not compile: `pnpm typecheck` names the line. These mistakes all compiled
// before, and a learner would have met them.
describe('what a page or form sends', () => {
  const questionId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();

  it('does not compile with a field that the server does not know', () => {
    const bookmark: Fields<'setBookmark'> = {
      questionId,
      bookmarked: true,
      // @ts-expect-error The page's other bookmarks are not part of it.
      bookmarkedQuestionIds: [questionId],
    };
    const exam: Fields<'submitExpiredExam'> = {
      sessionId,
      // @ts-expect-error The field is called `finalDraftAnswer`.
      finalAnswer: null,
    };

    expectTypeOf<Requests['setBookmark']>().toBeCallableWith(bookmark);
    expectTypeOf<Requests['submitExpiredExam']>().toBeCallableWith(exam);
  });

  it('does not compile without a field that is always required', () => {
    expectTypeOf<Requests['setPracticeSessionQuestionMark']>().toBeCallableWith(
      // @ts-expect-error The mark itself is missing.
      { sessionId, questionId },
    );
    expectTypeOf<Requests['createCheckoutSession']>().toBeCallableWith(
      // @ts-expect-error The offer that the learner was shown is missing.
      { plan: 'monthly', renewalOptIn: true },
    );
  });

  // The server takes a missing filter for "all", so the count would be wrong.
  it('does not compile without a filter that the page counts by', () => {
    // @ts-expect-error The statuses are missing.
    const all: AvailableQuestionsCountFilters = {
      tagSlugs: [],
      difficulties: [],
    };
    // @ts-expect-error The levels are missing.
    const byStatus: QuickPracticeStatusCountFilters = { tagSlugs: [] };

    expectTypeOf<Requests['countAvailableQuestions']>().toBeCallableWith(all);
    expectTypeOf<
      Requests['countAvailableQuestionsByStatus']
    >().toBeCallableWith(byStatus);
  });

  it('does not compile with a word or a type that the server does not take', () => {
    expectTypeOf<Requests['getNextQuestion']>().toBeCallableWith({
      // @ts-expect-error The level is called `medium`.
      filters: { difficulties: ['moderate'] },
    });
    expectTypeOf<Requests['getAttemptedQuestions']>().toBeCallableWith({
      limit: 20,
      offset: 0,
      // @ts-expect-error The order is called `difficulty`.
      sort: 'hardest-first',
    });
    expectTypeOf<
      Requests['createTrialPaymentMethodSetupSession']
    >().toBeCallableWith({
      expectedPlan: 'monthly',
      expectedDisclosureVersion: '2026-12-24',
      // @ts-expect-error The trial ends at a time, not on a day.
      expectedTrialEndsAt: '2027-01-02',
      renewalOptIn: true,
    });
  });

  // A check that hides its type, such as one that starts with `z.preprocess`,
  // would let a page send anything again. It can hide all fields, one of them,
  // or what is inside one.
  it('has a known type in every field', () => {
    type Untyped = {
      [Name in keyof Requests]: [HidesAType<Fields<Name>>] extends [never]
        ? never
        : Name;
    }[keyof Requests];

    expectTypeOf<Untyped>().toBeNever();
  });

  it('would notice a hidden type at any depth', () => {
    expectTypeOf<HidesAType<unknown>>().toEqualTypeOf<true>();
    expectTypeOf<HidesAType<{ id?: unknown }>>().toEqualTypeOf<true>();
    expectTypeOf<HidesAType<{ tagSlugs: unknown[] }>>().toEqualTypeOf<true>();
    expectTypeOf<
      HidesAType<{ mode: 'tutor'; filters?: { tagSlugs: unknown } }>
    >().toEqualTypeOf<true>();
  });

  it('compiles with what the server takes', () => {
    expectTypeOf<Requests['submitQuestionReport']>().toBeCallableWith({
      questionId,
      category: 'other',
      comment: null,
    });
  });
});
