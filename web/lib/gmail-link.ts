function gmailMailbox(mailbox?: string): string {
  const account = mailbox?.trim() ? `?authuser=${encodeURIComponent(mailbox.trim())}` : '';
  return `https://mail.google.com/mail/${account}`;
}

/** Gmail can resolve the API message ID as a legacy alias. A fresh tab may need search instead. */
export function gmailMessageUrl(messageId: string, mailbox?: string): string {
  return `${gmailMailbox(mailbox)}#all/${encodeURIComponent(messageId)}`;
}

export function gmailSearchUrl({ subject, from }: { subject: string; from: string }, mailbox?: string): string | null {
  const phrase = subject.replace(/["\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
  const sender = from.match(/[\w.!#$%&'*+/=?^_`{|}~-]+@[\w.-]+\.[a-z]{2,}/i)?.[0];
  const terms = [phrase && `subject:"${phrase}"`, sender && `from:${sender}`].filter(Boolean);
  if (!terms.length) return null;

  return `${gmailMailbox(mailbox)}#search/${encodeURIComponent(['in:anywhere', ...terms].join(' '))}`;
}

/** Searches the whole mailbox for a job's company. Null when the job has no company to search by. */
export function gmailJobSearchUrl({ company }: { company: string }, mailbox?: string): string | null {
  const name = company.replace(/["\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return null;

  return `${gmailMailbox(mailbox)}#search/${encodeURIComponent(`in:anywhere "${name}"`)}`;
}
