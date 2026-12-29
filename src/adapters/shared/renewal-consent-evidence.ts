import type {
  RenewalConsentRecord,
  RenewalConsentRecordInput,
} from '@/src/domain/entities';

function dateMatches(left: Date | null, right: Date | null): boolean {
  if (left === null || right === null) return left === right;
  return left.getTime() === right.getTime();
}

export function immutableEvidenceMatches(
  row: RenewalConsentRecord,
  input: RenewalConsentRecordInput,
): boolean {
  return (
    row.cancellationDeadline.getTime() ===
      input.cancellationDeadline.getTime() &&
    evidenceMatchesExceptDeadline(row, input)
  );
}

export function evidenceMatchesExceptDeadline(
  row: RenewalConsentRecord,
  input: Omit<RenewalConsentRecordInput, 'cancellationDeadline'>,
): boolean {
  return (
    (row.userId === null || row.userId === input.userId) &&
    row.consumerReference === input.consumerReference &&
    row.externalCustomerId === input.externalCustomerId &&
    row.externalSubscriptionId === input.externalSubscriptionId &&
    row.checkoutSessionId === input.checkoutSessionId &&
    row.setupSessionId === input.setupSessionId &&
    row.applicationSourceId === input.applicationSourceId &&
    row.plan === input.plan &&
    row.amountCents === input.amountCents &&
    row.currency === input.currency &&
    row.frequency === input.frequency &&
    dateMatches(row.trialEndsAt, input.trialEndsAt) &&
    row.cancellationMethod === input.cancellationMethod &&
    row.disclosureSnapshot === input.disclosureSnapshot &&
    row.disclosureVersion === input.disclosureVersion &&
    row.termsVersion === input.termsVersion &&
    row.termsHash === input.termsHash &&
    row.consentSource === input.consentSource &&
    row.acceptedAt.getTime() === input.acceptedAt.getTime() &&
    row.consentKind === input.consentKind &&
    row.priorAmountCents === input.priorAmountCents &&
    row.proposedAmountCents === input.proposedAmountCents &&
    dateMatches(row.effectiveRenewalAt, input.effectiveRenewalAt)
  );
}
