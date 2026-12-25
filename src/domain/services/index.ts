export { answerKeyChanged, type KeyChoice } from './answer-key';
export {
  determineNonEntitledReason,
  isEntitled,
  type NonEntitledReason,
} from './entitlement';
export {
  computeExamAllotmentSeconds,
  computeExamDeadline,
  getPracticeSessionTiming,
  isExamExpired,
  type PracticeSessionTiming,
  remainingExamSeconds,
} from './exam-timer';
export { type GradeResult, gradeAnswer } from './grading';
export {
  type AttemptHistory,
  selectNextQuestionId,
} from './question-selection';
export {
  computeSessionScore,
  contentInDoubt,
  countsIfEndedNow,
  countsTowardScore,
  hadFairChanceAtEnd,
  type SessionScore,
  type UngradedReason,
  ungradedReason,
} from './scoring';
export {
  computeSessionProgress,
  getNextQuestionId,
  type SessionProgress,
  shouldShowExplanation,
} from './session';
export {
  computeSessionDurationSeconds,
  computeSessionStats,
  type SessionStats,
} from './session-stats';
export { createQuestionSeed, createSeed, shuffleWithSeed } from './shuffle';
export {
  computeAccuracy,
  computeStreak,
  filterAttemptsInWindow,
} from './statistics';
export {
  addBillingMonths,
  nextAnniversaryRenewalAt,
} from './subscription-anniversary';
export {
  type CanonicalSubscriptionCandidate,
  compareCanonicalSubscriptionCandidates,
  hasEntitledSubscriptionTier,
  subscriptionEntitlementTier,
} from './subscription-canonicalization';
export {
  type SubscriptionWriteCandidate,
  shouldPersistSubscriptionWrite,
} from './subscription-write-guard';
export {
  DAY_MS,
  EXAM_FINAL_DRAFT_FLUSH_GRACE_MS,
  EXAM_SECONDS_PER_QUESTION,
  MS_PER_SECOND,
  SECONDS_PER_DAY,
} from './time-constants';
export { canStillSaveTrialCard, TRIAL_CARD_CUTOFF_MS } from './trial-card';
export { classifyTrialEnding, type TrialEnding } from './trial-ending';
export {
  canStillOfferTrialEnd,
  GUARANTEED_TRIAL_MS,
  latestCheckoutExpiry,
  MAX_CHECKOUT_OPEN_MS,
  quoteTrialEnd,
  TRIAL_START_ALLOWANCE_MS,
} from './trial-offer';
