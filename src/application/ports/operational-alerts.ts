// DEBT-505: conditions a person must act on, and a drill that proves the
// alert path. An alert carries fixed fields
// only, a kind from this closed list or that of the refused page requests, and
// a count, so neither personal data nor free text can reach the alert channel.
// Callers keep their log line beside each alert, for diagnosis.
export const OPERATIONAL_ALERT_KINDS = [
  'renewal_notice_deadline_missed',
  'anniversary_reminder_deadline_missed',
  'renewal_notice_send_by_cutoff_passed',
  'renewal_notice_outcome_unknown',
  'renewal_notice_terminal_failure',
  'checkout_stripe_holds_unrecorded',
  'clerk_backend_call_limiter_failed',
  // DEBT-503 item 3, one kind per impact, so a lesser one never spends the
  // cooldown of a worse one. Our site-wide sign-in limit refused requests:
  // returning visitors everywhere wait.
  'clerk_site_limit_reached',
  // DEBT-503 item 4: a limit only real accounts can fill refused a refresh of
  // a session Clerk signed, so real people waited; the response is raising
  // that limit.
  'clerk_signed_in_limit_reached',
  // Clerk refused or failed our calls: a user lookup's 429, or session
  // refreshes and handshake nonce lookups failing past a threshold.
  'clerk_backend_calls_refused',
  // Clerk's middleware could not fetch Clerk's signing keys, so every
  // signed-in visitor on that server instance was signed out.
  'clerk_signing_keys_unavailable',
  // DEBT-503 item 5: session tokens failed their signature check past a
  // threshold, as every token does when CLERK_JWT_KEY is not Clerk's key.
  'clerk_session_tokens_rejected',
  // DEBT-503 item 4: the runtime refused to copy a request without its
  // refresh cookies, so Clerk was handed them on a GET the limiter did not
  // count, and can refresh it uncounted.
  'clerk_refresh_cookie_strip_failed',
  // DEBT-501 item 1: the Stripe reconcile run stopped before its last page,
  // and nothing resumes it, so later rows go unrepaired.
  'stripe_reconcile_stopped_early',
  // DEBT-501 item 9: no scheduled full reconcile run started in a day, or one
  // started and never finished, so nothing is repairing subscription drift.
  'stripe_reconcile_stopped',
  // DEBT-501 item 9: one subscription failed in each of the last three
  // finished reconcile runs; a failing row never reaches duplicate detection.
  'stripe_reconcile_row_failing',
  // BUG-343: a customer holds, or held, a second live Stripe subscription. A
  // Checkout completed beside another, the webhook kept the stored one over an
  // entitled competitor, or the daily reconcile found duplicates.
  'stripe_duplicate_subscription',
  // DEBT-414 F19b: a trial sold with an exact end completed without evidence
  // that matches the trial Stripe ran. It cannot be converted to a paid
  // subscription until a person corrects it. Or a refused add-card page's card
  // was already in use past its trial, so a charge may need refunding.
  'trial_consent_unusable',
  // DEBT-552: a completion needs review, or the daily check found a
  // missing Checkout agreement, a missing buyer copy or an unreadable check.
  'checkout_consent_unusable',
  'checkout_consent_missing',
  'checkout_acknowledgment_missing',
  'checkout_consent_check_failed',
  // A scheduled GitHub check, the alert watcher among them, has stopped.
  'scheduled_checks_stopped',
  // The check that the scheduled checks run needs a person: GitHub refused
  // it (a token expired or was revoked), rate-limited it for want of a token,
  // the token cannot be sent, or GitHub's answer changed shape.
  'scheduled_checks_unreadable',
  // DEBT-542: the `dev` preview did not answer a signed-out request with
  // Vercel's login, or its configured address is unset or malformed. Every
  // preview shares the database that holds the real question bank.
  'preview_login_unconfirmed',
  // A periodic drill that proves the alert path works; no action needed.
  'operational_alert_drill',
] as const;

/** The requests that our pages and forms send. */
export type PageRequest =
  | 'countAvailableQuestions'
  | 'countAvailableQuestionsByStatus'
  | 'createCheckoutSession'
  | 'createPortalSession'
  | 'createTrialPaymentMethodSetupSession'
  | 'discardPracticeSession'
  | 'endPracticeSession'
  | 'finalizeExamAnswers'
  | 'getAttemptedQuestions'
  | 'getBookmarkQuestionIds'
  | 'getBookmarks'
  | 'getBookmarkStatus'
  | 'getCompletedSessionQuestionsWithFeedback'
  | 'getIncompletePracticeSession'
  | 'getNextQuestion'
  | 'getPracticeSessionReview'
  | 'getPracticeSessionSummary'
  | 'getPracticeSessionTiming'
  | 'getPreviousAttempt'
  | 'getQuestionBySlug'
  | 'getQuestionRating'
  | 'getSessionHistory'
  | 'getSessionQuestion'
  | 'getTags'
  | 'getUserStats'
  | 'rateQuestion'
  | 'saveExamDraftAnswer'
  | 'setBookmark'
  | 'setPracticeSessionQuestionMark'
  | 'startPracticeSession'
  | 'submitAnswer'
  | 'submitQuestionReport';

/**
 * DEBT-559: the server refused what this request sent, so the page that sends
 * it is broken. The request is part of the kind, so each has its own cooldown
 * and its own email.
 */
export type RefusedPageRequestKind = `page_request_refused.${PageRequest}`;

export type OperationalAlertKind =
  (typeof OPERATIONAL_ALERT_KINDS)[number] | RefusedPageRequestKind;

export type OperationalAlert = {
  kind: OperationalAlertKind;
  count: number;
};

/**
 * What became of a raised alert: handed to the alert channel, suppressed, or
 * failed and logged. A cooldown suppresses one when its kind was raised
 * recently. Refused page requests, except the three about paying, also share a
 * limit.
 */
export type OperationalAlertOutcome = 'sent' | 'suppressed' | 'failed';

export interface OperationalAlerts {
  /**
   * Resolves once the alert is sent, suppressed, or failed and logged, saying
   * which. It never rejects: an alert that cannot be sent must not change the
   * caller's outcome.
   */
  raise(alert: OperationalAlert): Promise<OperationalAlertOutcome>;
}
