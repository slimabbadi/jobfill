import { and, desc, eq, gte, isNotNull, isNull } from 'drizzle-orm';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { cleanTitle } from '@shared/job';
import { norm } from '@shared/text';
import type { Db } from './db';
import type { EmailKind, Job } from './db/schema';
import { emails, gmailMessages, jobs } from './db/schema';
import { listJobs, setStatus } from './jobs';
import type { Judge, JudgedEmail, Verdict } from './judge';
import { byWords } from './judge';
import { isClosed } from './stages';

export interface IncomingEmail {
  id: string;
  from: string;
  subject: string;
  text: string;
  receivedAt: Date;
}

const KIND_STATUS: Record<EmailKind, Status | null> = {
  received: 'applied',
  interview: 'interviewing',
  offer: 'offer',
  rejected: 'rejected',
  unsorted: null,
};

const LEGAL_FORM = /\b(gmbh|mbh|ag|se|kg|co|ug|ev|inc|ltd|llc|corp|group|holding|gruppe)\b/g;
const companyKey = (name: string) => norm(name).replace(LEGAL_FORM, '').replace(/\s+/g, ' ').trim();
const containsWords = (text: string, words: string) => ` ${text} `.includes(` ${words} `);

/** Empty when the name is too vague to search for, such as a job title saved as the company. */
function searchableCompany(job: Job): string {
  const key = companyKey(job.company);
  return key.length > 2 && !containsWords(norm(job.title), key) ? key : '';
}

/** Jobs at the company an email is from or about. The sender counts most, then the subject. */
function jobsMentioned(jobs: Job[], email: IncomingEmail): { found: Job[]; isSender: boolean } {
  const companies = jobs.map((job) => ({ job, key: searchableCompany(job) })).filter((c) => c.key);
  for (const place of [email.from, email.subject, email.text]) {
    const text = norm(place);
    const found = companies.filter((c) => containsWords(text, c.key)).map((c) => c.job);
    if (found.length) return { found, isSender: place === email.from };
  }
  return { found: [], isSender: false };
}

/** The one job an email is about, or null when several fit equally. */
function pickJob(found: Job[], email: IncomingEmail): Job | null {
  if (found.length === 1) return found[0];
  const text = norm(`${email.subject} ${email.text}`);
  const named = found.filter((j) => j.title && containsWords(text, norm(cleanTitle(j.title))));
  if (named.length === 1) return named[0];
  const open = found.filter((j) => !isClosed(j.status));
  return open.length === 1 ? open[0] : null;
}

const isLater = (next: Status, current: Status) => STATUSES.indexOf(next) > STATUSES.indexOf(current);

const EXCERPT_CHARS = 600;

export type Outcome = 'duplicate' | 'no_match' | 'dismissed' | 'linked' | 'needs_review';

/** Asks the judge, and falls back to word matching when the model can't be reached. */
async function judgeEmail(judge: Judge, input: JudgedEmail): Promise<Verdict> {
  try {
    return await judge(input);
  } catch (error) {
    console.error('The AI judge failed, using word matching:', error instanceof Error ? error.message : error);
    return byWords(input);
  }
}

/** Word matching found a phrase that means something else than what was filed. */
export function contradicts(email: { kind: EmailKind; wordsKind: EmailKind | null }): boolean {
  return email.wordsKind !== null && email.wordsKind !== email.kind;
}

/**
 * Stores an email about a tracked job as a suggestion. Never changes a job's status by itself.
 * Only emails that name a company on the list reach the judge.
 */
export async function fileEmail(db: Db, email: IncomingEmail, judge: Judge = byWords): Promise<Outcome> {
  const { found, isSender } = jobsMentioned(await listJobs(db), email);
  if (!found.length) return 'no_match';
  if (await db.$count(emails, eq(emails.id, email.id))) return 'duplicate';

  const job = pickJob(found, email);
  const named = job ?? found[0];
  const input = { from: email.from, subject: email.subject, text: email.text, job: named.title ? `${named.company}, ${named.title}` : named.company };
  // Word matching always runs, to check the model's answer.
  const words = await byWords(input);
  const verdict = judge === byWords ? words : await judgeEmail(judge, input);
  const wordsKind = words.phrase ? (words.kind as EmailKind) : null;
  // Without a known phrase, only the company's own emails are worth showing. A model decides itself.
  if (!verdict.judgedBy && verdict.kind === 'unsorted' && !isSender) return 'no_match';

  // Set aside only when word matching agrees there's nothing in it.
  const dismissed = verdict.kind === 'unrelated' && !wordsKind;
  const kind: EmailKind = verdict.kind === 'unrelated' ? 'unsorted' : verdict.kind;
  const next = KIND_STATUS[kind];
  // A receipt or rejection the job's status already covers has nothing to decide, so file it,
  // unless word matching reads it differently.
  const settled =
    !!job && !contradicts({ kind, wordsKind }) && (kind === 'received' || kind === 'rejected') && !!next && !isLater(next, job.status);
  const inserted = await db
    .insert(emails)
    .values({
      id: email.id,
      from: email.from,
      subject: email.subject,
      excerpt: email.text.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_CHARS),
      receivedAt: email.receivedAt,
      kind,
      phrase: words.phrase,
      wordsKind,
      judgedBy: verdict.judgedBy,
      confidence: verdict.confidence,
      reason: verdict.reason,
      jobId: job?.id ?? null,
      // A dismissed email is kept as ignored, so it isn't judged again each time a job changes.
      state: dismissed ? 'ignored' : settled ? 'accepted' : 'pending',
    })
    .onConflictDoNothing()
    .returning({ id: emails.id });
  if (!inserted.length) return 'duplicate';
  return dismissed ? 'dismissed' : settled ? 'linked' : 'needs_review';
}

const KEEP_DAYS = 90;

/**
 * Matches cached emails that no job claimed yet against the current job list, without asking
 * Gmail again. Run after jobs are added or renamed. Returns how many were filed.
 */
export async function rematchCached(db: Db, now = new Date(), judge: Judge = byWords): Promise<number> {
  const since = new Date(now.getTime() - KEEP_DAYS * 86_400_000);
  const unclaimed = await db
    .select({ message: gmailMessages })
    .from(gmailMessages)
    .leftJoin(emails, eq(emails.id, gmailMessages.id))
    .where(and(isNull(emails.id), isNotNull(gmailMessages.fetchedAt), gte(gmailMessages.receivedAt, since)));
  let filed = 0;
  for (const { message } of unclaimed) {
    const outcome = await fileEmail(db, { ...message, receivedAt: message.receivedAt! }, judge);
    if (outcome === 'linked' || outcome === 'needs_review') filed++;
  }
  return filed;
}

/**
 * Asks the judge again about replies still waiting for you, using the cached full text when
 * there is one. They stay waiting: nothing is filed or set aside. Returns what changed.
 */
export async function rejudgePending(db: Db, judge: Judge) {
  const waiting = await db
    .select({ email: emails, text: gmailMessages.text, job: jobs })
    .from(emails)
    .leftJoin(gmailMessages, eq(gmailMessages.id, emails.id))
    .leftJoin(jobs, eq(jobs.id, emails.jobId))
    .where(eq(emails.state, 'pending'));
  const results = [];
  for (const { email, text, job } of waiting) {
    const input = {
      from: email.from,
      subject: email.subject,
      text: text || email.excerpt,
      job: job ? (job.title ? `${job.company}, ${job.title}` : job.company) : 'unknown',
    };
    const words = await byWords(input);
    const verdict = await judge(input);
    const kind: EmailKind = verdict.kind === 'unrelated' ? 'unsorted' : verdict.kind;
    const wordsKind = words.phrase ? (words.kind as EmailKind) : null;
    await db
      .update(emails)
      .set({
        kind,
        phrase: words.phrase,
        wordsKind,
        judgedBy: verdict.judgedBy,
        confidence: verdict.confidence,
        reason: verdict.kind === 'unrelated' ? `${verdict.judgedBy} thinks this isn’t about the application.` : verdict.reason,
      })
      .where(and(eq(emails.id, email.id), eq(emails.state, 'pending')));
    results.push({ id: email.id, before: email.kind, verdict: verdict.kind, confidence: verdict.confidence, wordsKind });
  }
  return results;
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
