import { and, desc, eq } from 'drizzle-orm';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { norm, similarity } from '@shared/text';
import type { IncomingEmail, Sorted } from './classify';
import type { Db } from './db';
import type { EmailKind, Job } from './db/schema';
import { emails } from './db/schema';
import { listJobs, setStatus } from './jobs';

export const KIND_STATUS: Record<EmailKind, Status | null> = {
  received: 'applied',
  interview: 'interviewing',
  offer: 'offer',
  rejected: 'rejected',
  other: null,
  unsorted: null,
};

const LEGAL_FORM = /\b(gmbh|mbh|ag|se|kg|co|ug|ev|inc|ltd|llc|corp|group|holding|gruppe)\b/g;
const companyKey = (name: string) => norm(name).replace(LEGAL_FORM, '').replace(/\s+/g, ' ').trim();
const containsWords = (text: string, words: string) => ` ${text} `.includes(` ${words} `);

/** The job an email is about, or null when none or several fit. */
export function matchJob(list: Job[], sorted: Pick<Sorted, 'company' | 'role'>): Job | null {
  const company = companyKey(sorted.company);
  if (!company) return null;
  let found = list.filter((j) => companyKey(j.company) === company);
  if (!found.length) {
    found = list.filter((j) => {
      const key = companyKey(j.company);
      return key.length > 2 && (containsWords(company, key) || containsWords(key, company));
    });
  }
  if (found.length === 1) return found[0];
  if (!found.length || !sorted.role) return null;
  const ranked = found.map((job) => ({ job, score: similarity(job.title, sorted.role) })).sort((a, b) => b.score - a.score);
  return ranked[0].score >= 0.5 && ranked[0].score > ranked[1].score ? ranked[0].job : null;
}

/** Whether `next` would move a job forward. Nothing an email says reopens a closed job on its own. */
function movesForward(current: Status, next: Status): boolean {
  return STATUSES.indexOf(next) > STATUSES.indexOf(current);
}

const READ_CHARS = 12_000;
const EXCERPT_CHARS = 600;

interface StoredEmail extends IncomingEmail {
  id: string;
  receivedAt: Date;
}

type Outcome = 'duplicate' | 'not_a_job_email' | 'linked' | 'needs_review';

/** Stores a job email as a suggestion. Never changes a job's status by itself. */
export async function ingestEmail(
  db: Db,
  email: StoredEmail,
  sort: (email: IncomingEmail) => Promise<Sorted | null>,
): Promise<Outcome> {
  const [seen] = await db.select({ id: emails.id }).from(emails).where(eq(emails.id, email.id));
  if (seen) return 'duplicate';

  const text = email.text.replace(/\s+/g, ' ').trim();
  const sorted = await sort({ from: email.from, subject: email.subject, text: text.slice(0, READ_CHARS) });
  if (sorted?.kind === 'not_a_job_email') {
    // Remember the id alone, so the next delivery isn't sorted again.
    await db
      .insert(emails)
      .values({ id: email.id, from: '', subject: '', excerpt: '', receivedAt: email.receivedAt, kind: 'other', confidence: 0, state: 'ignored' })
      .onConflictDoNothing();
    return 'not_a_job_email';
  }

  const kind: EmailKind = sorted?.kind ?? 'unsorted';
  const job = sorted && matchJob(await listJobs(db), sorted);
  const next = KIND_STATUS[kind];
  // A receipt for a job already marked as applied has nothing to decide, so file it.
  const nothingToDo = !!job && kind === 'received' && !movesForward(job.status, next!);
  const inserted = await db
    .insert(emails)
    .values({
      id: email.id,
      from: email.from,
      subject: email.subject,
      excerpt: text.slice(0, EXCERPT_CHARS),
      receivedAt: email.receivedAt,
      kind,
      confidence: sorted ? Math.min(1, Math.max(0, sorted.confidence)) : 0,
      jobId: job?.id ?? null,
      state: nothingToDo ? 'accepted' : 'pending',
    })
    .onConflictDoNothing()
    .returning({ id: emails.id });
  if (!inserted.length) return 'duplicate';
  return nothingToDo ? 'linked' : 'needs_review';
}

export function pendingEmails(db: Db) {
  return db.select().from(emails).where(eq(emails.state, 'pending')).orderBy(desc(emails.receivedAt));
}

/** Files an email under a job and applies the status the user confirmed. Null keeps the status. */
export async function acceptEmail(db: Db, emailId: string, jobId: string, status: Status | null): Promise<void> {
  await db.transaction(async (tx) => {
    const [email] = await tx
      .update(emails)
      .set({ state: 'accepted', jobId })
      .where(and(eq(emails.id, emailId), eq(emails.state, 'pending')))
      .returning();
    if (email && status) await setStatus(tx, jobId, status, email.receivedAt);
  });
}

export async function ignoreEmail(db: Db, emailId: string): Promise<void> {
  await db.update(emails).set({ state: 'ignored' }).where(eq(emails.id, emailId));
}
