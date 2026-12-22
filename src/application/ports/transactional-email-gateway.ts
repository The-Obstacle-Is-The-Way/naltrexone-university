export type TransactionalEmailPayload = {
  from: string;
  to: string;
  replyTo: string;
  subject: string;
  html: string;
  text: string;
};

export type TransactionalEmailSendInput = {
  /**
   * The notice this email carries. The provider returns it in each report on
   * the email, which can arrive before this call does (DEBT-414 F21).
   */
  deliveryId: string;
  idempotencyKey: string;
  payload: TransactionalEmailPayload;
};

export type TransactionalEmailSendResult =
  // The provider accepted the message; this is not inbox-delivery evidence.
  | { status: 'accepted'; providerEventId: string }
  | { status: 'transient_failure'; failureCode: string }
  | { status: 'terminal_failure'; failureCode: string }
  | { status: 'outcome_unknown'; failureCode: string };

export interface TransactionalEmailGateway {
  isConfigured(): boolean;
  send(
    input: TransactionalEmailSendInput,
  ): Promise<TransactionalEmailSendResult>;
}
