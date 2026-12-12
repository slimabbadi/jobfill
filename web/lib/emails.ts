import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { cleanTitle } from '@shared/job';
import { norm } from '@shared/text';
import type { Db } from './db';
import type { EmailKind, Job } from './db/schema';
import { emails, gmailMessages, jobs } from './db/schema';
import { shortDate } from './dates';
import { guessCompany, guessRole } from './guess';
import { addJob, setStatus, writeJobs } from './jobs';
import { mentionsJob } from './keywords';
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

type MatchableJob = Pick<Job, 'id' | 'company' | 'title' | 'status'>;
type Company = { job: MatchableJob; key: string };

/** Empty when the name is too vague to search for, such as a job title saved as the company. */
function searchableCompany(job: MatchableJob): string {
  const key = companyKey(job.company);
  return key.length > 2 && !containsWords(norm(job.title), key) ? key : '';
}

async function loadCompanies(db: Db): Promise<Company[]> {
  const active = await db.select({ id: jobs.id, company: jobs.company, title: jobs.title, status: jobs.status })
    .from(jobs).where(isNull(jobs.deletedAt)).orderBy(desc(jobs.updatedAt));
  return active.map((job) => ({ job, key: searchableCompany(job) })).filter((company) => company.key);
}

/** Jobs at the company an email is from or about. The sender counts most, then the subject. */
function jobsMentioned(companies: Company[], email: IncomingEmail): { found: MatchableJob[]; isSender: boolean } {
  for (const place of [email.from, email.subject, email.text]) {
    const text = norm(place);
    const found = companies.filter((c) => containsWords(text, c.key)).map((c) => c.job);
    if (found.length) return { found, isSender: place === email.from };
  }
  return { found: [], isSender: false };
}

/** The one job an email is about, or null when several fit equally. */
function pickJob(found: MatchableJob[], email: IncomingEmail): MatchableJob | null {
  if (found.length === 1) return found[0];
  const text = norm(`${email.subject} ${email.text}`);
  const named = found.filter((j) => j.title && containsWords(text, norm(cleanTitle(j.title))));
  if (named.length === 1) return named[0];
  const open = found.filter((j) => !isClosed(j.status));
  return open.length === 1 ? open[0] : null;
}

const isLater = (next: Status, current: Status) => STATUSES.indexOf(next) > STATUSES.indexOf(current);

const EXCERPT_CHARS = 600;

export type Outcome = 'duplicate' | 'no_match' | 'dismissed' | 'found' | 'linked' | 'needs_review';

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
export async function fileEmail(
  db: Db,
  email: IncomingEmail,
  judge: Judge = byWords,
  options: { discover?: boolean } = {},
): Promise<Outcome> {
  return fileAgainstCompanies(db, email, await loadCompanies(db), judge, options.discover ?? false);
}

async function fileAgainstCompanies(
  db: Db, email: IncomingEmail, companies: Company[], judge: Judge, discover: boolean,
): Promise<Outcome> {
  const { found, isSender } = jobsMentioned(companies, email);
  if (!found.length) return discover ? discoverApplication(db, email, judge) : 'no_match';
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

/**
 * An email about an application to a company that isn't on the board: kept as found, with the
 * company and role it seems to be for, so the owner can add the job in one step.
 */
async function discoverApplication(db: Db, email: IncomingEmail, judge: Judge): Promise<Outcome> {
  if (!mentionsJob(email)) return 'no_match';
  if (await db.$count(emails, eq(emails.id, email.id))) return 'duplicate';
  const company = guessCompany(email);
  const input = {
    from: email.from,
    subject: email.subject,
    text: email.text,
    job: company ? `a role at ${company}` : 'not known',
  };
  const words = await byWords(input);
  const verdict = judge === byWords ? words : await judgeEmail(judge, input);
  // Only clear signs of an application: a receipt, interview, offer or rejection.
  if (verdict.kind === 'unrelated' || verdict.kind === 'unsorted') return 'no_match';
  const inserted = await db
    .insert(emails)
    .values({
      id: email.id,
      from: email.from,
      subject: email.subject,
      excerpt: email.text.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_CHARS),
      receivedAt: email.receivedAt,
      kind: verdict.kind,
      phrase: words.phrase,
      wordsKind: words.phrase ? (words.kind as EmailKind) : null,
      judgedBy: verdict.judgedBy,
      confidence: verdict.confidence,
      reason: verdict.reason,
      jobId: null,
      company,
      role: guessRole(email, company),
      state: 'found',
    })
    .onConflictDoNothing()
    .returning({ id: emails.id });
  return inserted.length ? 'found' : 'duplicate';
}

const KEEP_DAYS = 365;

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
    .where(and(
      isNull(emails.id),
      isNotNull(gmailMessages.fetchedAt),
      gte(gmailMessages.receivedAt, since),
      or(ne(gmailMessages.from, ''), ne(gmailMessages.subject, ''), ne(gmailMessages.text, '')),
    ));
  const companies = unclaimed.length ? await loadCompanies(db) : [];
  let filed = 0;
  for (const { message: { receivedAt, ...message } } of unclaimed) {
    if (!receivedAt) continue;
    const outcome = await fileAgainstCompanies(db, { ...message, receivedAt }, companies, judge, false);
    if (outcome === 'linked' || outcome === 'needs_review') filed++;
  }
  // Applications found earlier whose company is on the board now become replies to check.
  const jobsNow = await loadCompanies(db);
  for (const email of await db.select().from(emails).where(eq(emails.state, 'found'))) {
    const mail = { ...email, text: `${email.company}\n${email.excerpt}` };
    const { found } = jobsMentioned(jobsNow, mail);
    if (!found.length) continue;
    await db
      .update(emails)
      .set({ state: 'pending', jobId: pickJob(found, mail)?.id ?? null })
      .where(and(eq(emails.id, email.id), eq(emails.state, 'found')));
    filed++;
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

/**
 * Looks through emails downloaded earlier for applications not on the board, a few at a time.
 * Each email is judged once. Returns how many were checked and how many are left.
 */
export async function discoverCached(db: Db, judge: Judge, limit = 40, now = new Date()) {
  const since = new Date(now.getTime() - KEEP_DAYS * 86_400_000);
  const unchecked = and(
    isNotNull(gmailMessages.fetchedAt),
    isNull(gmailMessages.judgedAt),
    ne(gmailMessages.text, ''),
    gte(gmailMessages.receivedAt, since),
    isNull(emails.id),
  );
  const batch = await db
    .select({ message: gmailMessages })
    .from(gmailMessages)
    .leftJoin(emails, eq(emails.id, gmailMessages.id))
    .where(unchecked)
    .orderBy(desc(gmailMessages.receivedAt))
    .limit(limit);
  const companies = batch.length ? await loadCompanies(db) : [];
  let found = 0;
  for (const { message: { receivedAt, ...message } } of batch) {
    if (!receivedAt) continue;
    const outcome = await fileAgainstCompanies(db, { ...message, receivedAt }, companies, judge, true);
    if (outcome === 'found') found++;
    await db.update(gmailMessages).set({ judgedAt: now }).where(eq(gmailMessages.id, message.id));
  }
  const [{ left }] = await db
    .select({ left: sql<number>`count(*)::int` })
    .from(gmailMessages)
    .leftJoin(emails, eq(emails.id, gmailMessages.id))
    .where(unchecked);
  return { checked: batch.length, found, left };
}

export interface FoundApplication {
  key: string;
  company: string;
  role: string;
  status: Status;
  ids: string[];
  first: Date;
  last: Date;
  subject: string;
  subjects: string[];
  /** Word matching read one of its emails differently from the model. */
  disputed: boolean;
}

/** One email of a found application, as the review shows it. No model reason: that can be long. */
export interface FoundEmail {
  id: string;
  from: string;
  subject: string;
  excerpt: string;
  /** The excerpt hit the stored limit, so Gmail has the rest. */
  partial: boolean;
  when: string;
  iso: string;
  kind: EmailKind;
  wordsKind: EmailKind | null;
  phrase: string;
}

/**
 * The emails behind one found application, newest first. Only rows still waiting as found are
 * returned, so an email decided in another tab shows up as missing instead of as stale evidence.
 * The determining email is the same one addFoundJob uses: the last in (receivedAt, id) order.
 */
export async function foundEmailEvidence(db: Db, ids: string[]): Promise<{ messages: FoundEmail[]; deciding: string | null }> {
  const rows = await db
    .select({
      id: emails.id,
      from: emails.from,
      subject: emails.subject,
      excerpt: emails.excerpt,
      receivedAt: emails.receivedAt,
      kind: emails.kind,
      wordsKind: emails.wordsKind,
      phrase: emails.phrase,
    })
    .from(emails)
    .where(and(inArray(emails.id, ids), eq(emails.state, 'found')))
    .orderBy(desc(emails.receivedAt), desc(emails.id));
  return {
    messages: rows.map((email) => ({
      ...email,
      partial: email.excerpt.length >= EXCERPT_CHARS,
      when: shortDate(email.receivedAt),
      iso: email.receivedAt.toISOString(),
    })),
    deciding: rows[0]?.id ?? null,
  };
}

/** Applications found in the mail that aren't on the board, one per company, newest first. */
export async function foundApplications(db: Db): Promise<FoundApplication[]> {
  const rows = await db.select({
    id: emails.id,
    company: emails.company,
    role: emails.role,
    kind: emails.kind,
    wordsKind: emails.wordsKind,
    receivedAt: emails.receivedAt,
    subject: emails.subject,
  }).from(emails).where(eq(emails.state, 'found')).orderBy(asc(emails.receivedAt), asc(emails.id));
  const groups = new Map<string, FoundApplication>();
  for (const email of rows) {
    const key = companyKey(email.company) || `email:${email.id}`;
    const group = groups.get(key);
    const status = KIND_STATUS[email.kind] ?? 'applied';
    if (!group) {
      groups.set(key, {
        key,
        company: email.company,
        role: email.role,
        status,
        ids: [email.id],
        first: email.receivedAt,
        last: email.receivedAt,
        subject: email.subject,
        subjects: [email.subject],
        disputed: contradicts(email),
      });
      continue;
    }
    // The latest email says where the application stands.
    Object.assign(group, { status, last: email.receivedAt, subject: email.subject, role: group.role || email.role });
    group.ids.push(email.id);
    group.subjects.push(email.subject);
    group.disputed ||= contradicts(email);
  }
  return [...groups.values()].sort((a, b) => b.last.getTime() - a.last.getTime());
}

/** Puts a found application on the board, at the stage its latest email shows, and files its emails there. */
export async function addFound(db: Db, ids: string[], company: string, role: string): Promise<string | null> {
  return (await addFoundJob(db, ids, company, role))?.id ?? null;
}

/** One ignored application, grouped the way the review shows a found one. */
export interface IgnoredApplication {
  key: string;
  company: string;
  role: string;
  ids: string[];
  last: Date;
  subject: string;
}

/**
 * Applications the owner set aside from Found in your email, newest first. Emails word matching
 * dismissed are not applications and stay out; so does anything without a company to look for.
 */
export async function ignoredApplications(db: Db): Promise<IgnoredApplication[]> {
  const rows = await db.select({
    id: emails.id, company: emails.company, role: emails.role, receivedAt: emails.receivedAt, subject: emails.subject,
  }).from(emails)
    .where(and(eq(emails.state, 'ignored'), ne(emails.company, ''), ne(emails.kind, 'unsorted')))
    .orderBy(asc(emails.receivedAt), asc(emails.id));
  const groups = new Map<string, IgnoredApplication>();
  for (const email of rows) {
    const key = companyKey(email.company);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, {
        key, company: email.company, role: email.role, ids: [email.id],
        last: email.receivedAt, subject: email.subject,
      });
      continue;
    }
    Object.assign(group, { last: email.receivedAt, subject: email.subject, role: group.role || email.role });
    group.ids.push(email.id);
  }
  return [...groups.values()].sort((a, b) => b.last.getTime() - a.last.getTime());
}

/**
 * Brings ignored mail back. Each email only wakes if it is still ignored, so running it twice
 * restores nothing twice. When the owner already tracks that company and role, the email is filed
 * under that job instead of creating a second application; otherwise it waits in Found again.
 */
export function restoreIgnoredFound(db: Db, ids: string[]): Promise<{ restored: number; filed: number }> {
  return writeJobs(db, async (tx) => {
    const rows = await tx.select({ id: emails.id, company: emails.company, role: emails.role })
      .from(emails)
      .where(and(
        inArray(emails.id, ids),
        eq(emails.state, 'ignored'),
        ne(emails.company, ''),
        ne(emails.kind, 'unsorted'),
      ))
      .orderBy(asc(emails.receivedAt), asc(emails.id));
    if (!rows.length) return { restored: 0, filed: 0 };
    const live = await tx.select({ id: jobs.id, company: jobs.company, title: jobs.title })
      .from(jobs).where(isNull(jobs.deletedAt));
    let filed = 0;
    for (const row of rows) {
      const company = norm(row.company);
      const role = norm(row.role);
      // The same narrow match adds a job beside: company and role together, nothing wider.
      const job = company && role
        ? live.find((j) => norm(j.company) === company && norm(j.title) === role)
        : undefined;
      await tx.update(emails)
        .set({ state: job ? 'accepted' : 'found', jobId: job?.id ?? null })
        .where(and(eq(emails.id, row.id), eq(emails.state, 'ignored')));
      if (job) filed++;
    }
    return { restored: rows.length, filed };
  });
}

/** Like addFound, and says whether the job is new or was already on the board. Job and emails commit together. */
export function addFoundJob(db: Db, ids: string[], company: string, role: string): Promise<{ id: string; created: boolean } | null> {
  return writeJobs(db, async (tx) => {
    const rows = await tx
      .select({ id: emails.id, kind: emails.kind, receivedAt: emails.receivedAt })
      .from(emails)
      .where(and(inArray(emails.id, ids), eq(emails.state, 'found')))
      .orderBy(asc(emails.receivedAt), asc(emails.id))
      .for('update');
    if (!rows.length) return null;
    const first = rows[0];
    const last = rows[rows.length - 1];
    const { id, existed } = await addJob(
      tx,
      { company, title: role, location: '', url: '', notes: '', appliedAt: first.receivedAt },
      'applied',
    );
    const status = KIND_STATUS[last.kind];
    // A new job is exactly this application; an existing one may be a different one at the same company.
    const live = existed
      ? (await tx.select({ status: jobs.status, appliedAt: jobs.appliedAt }).from(jobs).where(eq(jobs.id, id)))[0]
      : { status: 'applied' as const, appliedAt: first.receivedAt };
    // A found application only moves a job forward, and only from its own time: an older
    // application at the same company must not undo a later one's stage.
    const advances = !!status && !!live && isLater(status, live.status)
      && (!live.appliedAt || last.receivedAt >= live.appliedAt);
    if (advances) await setStatus(tx, id, status, last.receivedAt);
    await tx
      .update(emails)
      .set({ state: 'accepted', jobId: id })
      .where(inArray(emails.id, rows.map((r) => r.id)));
    return { id, created: !existed };
  });
}

export async function ignoreFound(db: Db, ids: string[]): Promise<void> {
  await db.update(emails).set({ state: 'ignored' }).where(and(inArray(emails.id, ids), eq(emails.state, 'found')));
}

export function pendingEmails(db: Db) {
  return db.select({
    id: emails.id, from: emails.from, subject: emails.subject, excerpt: emails.excerpt, kind: emails.kind,
    jobId: emails.jobId, confidence: emails.confidence, reason: emails.reason, wordsKind: emails.wordsKind,
    phrase: emails.phrase, receivedAt: emails.receivedAt, company: emails.company, role: emails.role,
  }).from(emails).where(eq(emails.state, 'pending')).orderBy(desc(emails.receivedAt), emails.id);
}

export function pendingEmailCount(db: Db): Promise<number> {
  return db.$count(emails, eq(emails.state, 'pending'));
}

/** Files an email under a job and applies the status the user confirmed. Null keeps the status. */
export async function acceptEmail(db: Db, emailId: string, jobId: string, status: Status | null): Promise<void> {
  await writeJobs(db, async (tx) => {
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
