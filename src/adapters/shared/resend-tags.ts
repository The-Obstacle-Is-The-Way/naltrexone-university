// DEBT-414 F21: the tag that names a renewal notice's delivery row on its
// email. The gateway sends it, and Resend returns it in every report on that
// email, so the webhook can match a report that arrives before the email's
// own ID is stored.
export const RENEWAL_NOTICE_DELIVERY_TAG = 'renewal_notice_delivery_id';
