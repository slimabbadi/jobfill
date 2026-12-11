import type { EmailKind } from '@/lib/db/schema';

/** How an email's meaning is worded on screen, for word matching and the model alike. */
export const READS_AS: Record<EmailKind, string> = {
  received: 'Application received',
  interview: 'Interview invitation',
  offer: 'Job offer',
  rejected: 'Rejection',
  unsorted: 'New email',
};
