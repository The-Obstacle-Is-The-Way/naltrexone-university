import { expect, onTestFinished, vi } from 'vitest';
import { createExamSubmissionHandler } from '@/app/api/practice/exam-submission/handler';
import { createControllerFactories } from '@/lib/container/controllers';
import type {
  GatewayFactories,
  RepositoryFactories,
} from '@/lib/container/types';
import { createUseCaseFactories } from '@/lib/container/use-cases';
import { ROUTES } from '@/lib/routes';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import * as bookmarkActions from '@/src/adapters/controllers/bookmark-actions';
import * as bookmarkController from '@/src/adapters/controllers/bookmark-controller';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as practiceController from '@/src/adapters/controllers/practice-controller';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import * as questionController from '@/src/adapters/controllers/question-controller';
import * as questionFeedbackActions from '@/src/adapters/controllers/question-feedback-actions';
import * as questionFeedbackController from '@/src/adapters/controllers/question-feedback-controller';
import * as questionViewActions from '@/src/adapters/controllers/question-view-actions';
import * as questionViewController from '@/src/adapters/controllers/question-view-controller';
import * as tagActions from '@/src/adapters/controllers/tag-actions';
import * as tagController from '@/src/adapters/controllers/tag-controller';
import {
  FakeAttemptRepository,
  FakeAuthGateway,
  FakeBookmarkRepository,
  FakeIdempotencyKeyRepository,
  FakeLogger,
  FakeOperationalAlerts,
  FakePaymentGateway,
  FakePracticeSessionRepository,
  FakeQuestionFeedbackRepository,
  FakeQuestionRepository,
  FakeRateLimiter,
  FakeRenewalConsentRecordRepository,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
  FakeTagRepository,
  FakeTrialOfferSigner,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import type {
  Attempt,
  PracticeSession,
  Question,
  Subscription,
  Tag,
  User,
} from '@/src/domain/entities';
import { createSubscription, createUser } from '@/src/domain/test-helpers';
import { expectRefusals } from '@/tests/shared/refused-page-requests';
import type * as examSubmission from './exam-submission';
import { nextTurn, sendAsNextDoes } from './page-shell-test-helpers';

const PAID_UNTIL = new Date('2099-01-01T00:00:00.000Z');
/** The payment provider's name for the learner's subscription. */
export const PROVIDER_IDS = {
  externalCustomerId: 'cus_in_memory',
  externalSubscriptionId: 'sub_in_memory',
};
export const PROVIDER_PAGES = {
  checkoutUrl: 'https://payments.example.org/checkout',
  trialSetupUrl: 'https://payments.example.org/card',
  portalUrl: 'https://payments.example.org/portal',
};

type InMemoryServerSeed = {
  user?: User;
  /** Paid for, unless given. Null for a learner who has never had one. */
  subscription?: Subscription | null;
  questions?: readonly Question[];
  attempts?: readonly Attempt[];
  sessions?: readonly PracticeSession[];
  tags?: readonly Tag[];
  now?: () => Date;
};

const { fetch } = globalThis;

function notNeededByThePages(): never {
  throw new Error('The in-memory server answers pages and forms only');
}

/** The reply as the page gets it. Next sends a copy, and only of plain data. */
function asSent<TReply>(reply: TReply): TReply {
  const copy = structuredClone(reply);
  expect(reply, 'Next sends plain data only').toStrictEqual(copy);
  return copy;
}

function once<TResult>(work: () => Promise<TResult>): () => Promise<TResult> {
  let result: Promise<TResult> | undefined;
  return () => {
    result ??= work();
    return result;
  };
}

type Send = <TReply>(action: () => Promise<TReply>) => Promise<TReply>;
const sendAtOnce: Send = (action) => action();

/**
 * The app's server with its database in memory: the real controllers and use
 * cases, wired by the container that production uses, over the maintained
 * fakes. So it refuses a request for the server's own reasons. A reply that a
 * test makes up does not, and hid three buttons that failed (BUG-403, BUG-406
 * and BUG-415). `.claude/rules/testing-browser.md` lists what it never does.
 *
 * A refusal fails the test, unless the test takes it with `takeRefusals`.
 */
export function createInMemoryServer(seed: InMemoryServerSeed = {}) {
  const now = seed.now ?? (() => new Date());
  const user = seed.user ?? createUser({ id: crypto.randomUUID() });
  const logger = new FakeLogger();
  const questions = new FakeQuestionRepository(seed.questions ?? []);
  const attempts = new FakeAttemptRepository(seed.attempts ?? []);
  const sessions = new FakePracticeSessionRepository(seed.sessions ?? []);
  const bookmarks = new FakeBookmarkRepository([], now);
  const feedback = new FakeQuestionFeedbackRepository([], now);
  const tags = new FakeTagRepository(seed.tags ?? []);
  const idempotencyKeys = new FakeIdempotencyKeyRepository(now);
  const subscription =
    seed.subscription === undefined
      ? createSubscription({
          userId: user.id,
          status: 'active',
          currentPeriodEnd: PAID_UNTIL,
        })
      : seed.subscription;
  const { externalCustomerId, externalSubscriptionId } = PROVIDER_IDS;
  const subscriptions = new FakeSubscriptionRepository(
    subscription ? [{ subscription, externalSubscriptionId }] : [],
  );
  const customers = new FakeStripeCustomerRepository();
  if (subscription)
    customers.restore({
      userIdToCustomerId: [[user.id, externalCustomerId]],
      customerIdToUserId: [[externalCustomerId, user.id]],
    });
  const consents = new FakeRenewalConsentRecordRepository();
  const cardSetups = new FakeTrialPaymentMethodSetupOperationRepository();
  const payments = new FakePaymentGateway({
    ...PROVIDER_PAGES,
    externalCustomerId,
    webhookResult: { eventId: 'evt_in_memory', type: 'none' },
    ...(subscription && {
      subscription: {
        ...PROVIDER_IDS,
        ...subscription,
        startedAt: subscription.createdAt,
        billingCycleAnchor: subscription.createdAt,
      },
    }),
  });
  const authGateway = new FakeAuthGateway(user);
  const rateLimiter = new FakeRateLimiter();
  const alerts = new FakeOperationalAlerts();

  const repositories: RepositoryFactories<null> = {
    createAttemptRepository: () => attempts,
    createBookmarkRepository: () => bookmarks,
    createIdempotencyKeyRepository: () => idempotencyKeys,
    createPracticeSessionRepository: () => sessions,
    createQuestionFeedbackRepository: () => feedback,
    createQuestionRepository: () => questions,
    createSubscriptionRepository: () => subscriptions,
    createTagRepository: () => tags,
    createClerkEventRepository: notNeededByThePages,
    createDeletedClerkUserRepository: notNeededByThePages,
    createPendingStripeCustomerCleanupRepository: notNeededByThePages,
    createRenewalConsentRecordRepository: () => consents,
    createRenewalNoticeDeliveryRepository: notNeededByThePages,
    createStripeCustomerRepository: () => customers,
    createStripeEventRepository: notNeededByThePages,
    createStripeReconcileRunRepository: notNeededByThePages,
    createTrialPaymentMethodSetupOperationRepository: () => cardSetups,
    createUserRepository: notNeededByThePages,
  };
  const gateways: GatewayFactories = {
    createAuthGateway: () => authGateway,
    createRateLimiter: () => rateLimiter,
    createOperationalAlerts: () => alerts,
    createPaymentGateway: () => payments,
    createResendWebhookVerifier: notNeededByThePages,
    createScheduledWorkflows: notNeededByThePages,
    createSha256Hasher: notNeededByThePages,
    createSignedOutReader: notNeededByThePages,
    createTransactionalEmailGateway: notNeededByThePages,
    createTrialOfferSigner: () => new FakeTrialOfferSigner(),
  };
  const primitives = {
    db: {
      // There is no database: each fake above holds its own data.
      transaction: <T>(action: (tx: null) => Promise<T>) => action(null),
    },
    env: { NEXT_PUBLIC_APP_URL: 'http://localhost:3000' },
    logger,
    now,
  };
  const useCases = createUseCaseFactories({
    primitives,
    repositories,
    gateways,
  });
  const controllers = createControllerFactories({
    primitives,
    repositories,
    gateways,
    useCases,
    getSessionClerkUserId: async () => 'user_in_memory',
  });

  const heldRequests = new Map<string, Promise<void>>();
  const heldReplies = new Map<string, Promise<void>>();
  function holdIn(held: Map<string, Promise<void>>, name: RequestName) {
    const { promise, resolve } = Promise.withResolvers<void>();
    held.set(name, promise);
    return resolve;
  }
  const sent: (() => Promise<unknown>)[] = [];
  const received: string[] = [];
  const answered = new Set<string>();
  const refusals: Refusal[] = [];
  onTestFinished(async () => {
    // A test can end while a request is on its way. The server does it all the
    // same, so the test still hears of a refusal.
    for (const finish of sent) await finish();
    expect(refusals, 'The server refused what this page sent').toEqual([]);
    expect(alerts.raised, 'The server alerted the owner').toEqual([]);
  });
  return {
    user,
    logger,
    questions,
    attempts,
    sessions,
    bookmarks,
    feedback,
    consents,
    payments,
    useCases,
    controllers,
    /** The requests that have reached the server, in order, done or not. */
    received: received as readonly string[],
    /** The requests that the server has done as asked. */
    answered: answered as ReadonlySet<string>,
    /** Answers this request with what the controller says. */
    answer<TOutput>(
      request: string,
      controller: () => Promise<ActionResult<TOutput>>,
      send: Send = sendAtOnce,
    ): Promise<ActionResult<TOutput>> {
      const finish = once(async () => {
        const reply = asSent(await controller());
        if (reply.ok) answered.add(request);
        else refusals.push({ request, code: reply.error.code });
        return reply;
      });
      sent.push(finish);
      return send(async () => {
        received.push(request);
        const isReplyFree = heldReplies.get(request);
        await heldRequests.get(request);
        const reply = await finish();
        await isReplyFree;
        return reply;
      });
    },
    /** What the server has refused, and the test has not taken yet. */
    refusals: refusals as readonly Refusal[],
    /** What the server has refused since the last call. */
    takeRefusals(): Refusal[] {
      const taken = refusals.splice(0);
      expectRefusals(taken);
      return taken;
    },
    /** Does this request only once the returned function has been called. */
    hold: (name: RequestName) => holdIn(heldRequests, name),
    /** Does this request at once, and keeps only its reply back until then. */
    holdReply: (name: RequestName) => holdIn(heldReplies, name),
  };
}

type Refusal = { request: string; code: string };
type InMemoryServer = ReturnType<typeof createInMemoryServer>;
type PageAction = (input: never) => Promise<ActionResult<unknown>>;
type RequestName =
  | keyof typeof examSubmission
  | keyof typeof bookmarkActions
  | keyof typeof practiceActions
  | keyof typeof questionActions
  | keyof typeof questionFeedbackActions
  | keyof typeof questionViewActions
  | keyof typeof tagActions;

/**
 * Sends every request of the page under test to the server, as Next sends it.
 * To see what the page does about an error, replace that one action's reply
 * after this call.
 */
export function connectPageTo(server: InMemoryServer) {
  const { controllers } = server;

  /** Each action of a module runs the controller's function of its name. */
  function connect<
    TActions extends { [Name in keyof TActions]: PageAction },
    TDeps,
  >(
    actions: TActions,
    controller: {
      [Name in keyof TActions]: (
        input: Parameters<TActions[Name]>[0],
        deps: TDeps,
      ) => ReturnType<TActions[Name]>;
    },
    createDeps: () => TDeps,
  ) {
    for (const name in actions) {
      const action: PageAction = actions[name];
      vi.mocked(action).mockImplementation((input) =>
        server.answer(
          name,
          () => controller[name](input, createDeps()),
          sendAsNextDoes,
        ),
      );
    }
  }

  connect(
    bookmarkActions,
    bookmarkController,
    controllers.createBookmarkControllerDeps,
  );
  connect(
    practiceActions,
    practiceController,
    controllers.createPracticeControllerDeps,
  );
  connect(
    questionActions,
    questionController,
    controllers.createQuestionControllerDeps,
  );
  connect(
    questionFeedbackActions,
    questionFeedbackController,
    controllers.createQuestionFeedbackControllerDeps,
  );
  connect(
    questionViewActions,
    questionViewController,
    controllers.createQuestionViewControllerDeps,
  );
  connect(tagActions, tagController, controllers.createTagControllerDeps);

  // The one request that is not a server action. Next does not queue it: the
  // page posts it to a route. All of that runs here, except the network.
  const submitExam = createExamSubmissionHandler(
    (input) =>
      server.answer('submitExpiredExam', () =>
        practiceController.finalizeExamAnswers(
          input as RequestOf<typeof practiceController.finalizeExamAnswers>,
          controllers.createPracticeControllerDeps(),
        ),
      ),
    notNeededByThePages,
  );
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url !== ROUTES.EXAM_SUBMISSION) return fetch(url, init);
    const request = new Request(url, init);
    // The browser adds these two itself, and lets no script set them.
    const headers = new Headers(request.headers);
    headers.set('origin', location.origin);
    headers.set('host', location.host);
    Object.defineProperty(request, 'headers', { value: headers });
    const response = await submitExam(request);
    await nextTurn();
    return response;
  });
}
