export type CreatePortalSessionInput = {
  userId: string;
  returnUrl: string;
  intent?: 'cancel';
  idempotencyKey?: string;
};

export type CreatePortalSessionOutput = { url: string };
