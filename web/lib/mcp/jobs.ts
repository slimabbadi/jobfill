import { and, desc, eq, ilike, isNull, ne, or, sql } from 'drizzle-orm';
import { urlKey } from '@shared/job';
import { norm } from '@shared/text';
import type { Status } from '@shared/types';
import type { Db } from '../db';
import { jobs, statusEvents } from '../db/schema';
import { addJob, markDeleted, updateJob, writeJobs, type JobInput } from '../jobs';
import { dayOf } from '../dates';
import { jobIssues, type JobIssue, type ValidationDuplicate } from './validation';

/** Search stays small enough to read in one answer; the tool refuses to ask for more. */
export const MAX_SEARCH_LIMIT = 50;
/** Status events kept per job. A job with more than this has a story longer than the tool needs. */
const MAX_HISTORY = 100;
const MAX_DUPLICATES = 5;

export interface JobSummary {
  id: string;
  company: string;
  title: string;
  location: string;
  url: string;
  status: Status;
  appliedOn: string | null;
  updatedAt: string;
  revision: number;
}

export interface JobDetail extends JobSummary {
  notes: string;
  createdAt: string;
  history: { status: Status; on: string; at: string }[];
  historyTruncated: boolean;
  duplicateCandidates: ValidationDuplicate[];
  issues: JobIssue[];
}

export interface SearchResult {
  jobs: JobSummary[];
  limit: number;
  hasMore: boolean;
}

const summaryColumns = {
  id: jobs.id,
  company: jobs.company,
  title: jobs.title,
  location: jobs.location,
  url: jobs.url,
  status: jobs.status,
  appliedAt: jobs.appliedAt,
  updatedAt: jobs.updatedAt,
  revision: jobs.revision,
};

const detailColumns = {
  ...summaryColumns,
  urlKey: jobs.urlKey,
  notes: jobs.notes,
  createdAt: jobs.createdAt,
};

type SummaryRow = {
  id: string;
  company: string;
  title: string;
  location: string;
  url: string;
  status: Status;
  appliedAt: Date | null;
  updatedAt: Date;
  revision: number;
};

const summary = (row: SummaryRow): JobSummary => ({
  id: row.id,
  company: row.company,
  title: row.title,
  location: row.location,
  url: row.url,
  status: row.status,
  appliedOn: row.appliedAt ? dayOf(row.appliedAt) : null,
  updatedAt: row.updatedAt.toISOString(),
  revision: Number(row.revision),
});

/** LIKE treats these as wildcards, which the owner did not mean when typing a company. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

/** A company, role or location search over the live board, limited and newest first. */
export async function searchJobs(
  db: Db,
  input: { query?: string; status?: Status; limit?: number },
): Promise<SearchResult> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 20), 1), MAX_SEARCH_LIMIT);
  const query = input.query?.trim() ?? '';
  const pattern = `%${escapeLike(query)}%`;
  const rows = await db
    .select(summaryColumns)
    .from(jobs)
    .where(
      and(
        isNull(jobs.deletedAt),
        input.status ? eq(jobs.status, input.status) : undefined,
        query
          ? or(ilike(jobs.company, pattern), ilike(jobs.title, pattern), ilike(jobs.location, pattern))
          : undefined,
      ),
    )
    .orderBy(desc(jobs.updatedAt), jobs.id)
    .limit(limit + 1);
  return {
    jobs: rows.slice(0, limit).map(summary),
    limit,
    hasMore: rows.length > limit,
  };
}

/**
 * Reads one live job with its history and the checks worth seeing before an edit. Gmail messages,
 * posting text, contacts and every other table stay out of this view.
 */
export async function readJob(db: Db, id: string): Promise<JobDetail | undefined> {
  const [row] = await db.select(detailColumns).from(jobs).where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
  if (!row) return undefined;
  const events = await db
    .select({ status: statusEvents.status, at: statusEvents.at })
    .from(statusEvents)
    .where(eq(statusEvents.jobId, id))
    .orderBy(desc(statusEvents.at), desc(statusEvents.id))
    .limit(MAX_HISTORY + 1);
  const truncated = events.length > MAX_HISTORY;
  // Newest first for the limit, then the oldest first for a timeline the owner reads forwards.
  const history = events.slice(0, MAX_HISTORY).reverse();
  const duplicates = await duplicateCandidates(db, {
    urlKey: row.urlKey,
    company: row.company,
    title: row.title,
    exceptId: row.id,
  });
  return {
    ...summary(row),
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    history: history.map((event) => ({ status: event.status, on: dayOf(event.at), at: event.at.toISOString() })),
    historyTruncated: truncated,
    duplicateCandidates: duplicates,
    issues: jobIssues(row, history, duplicates),
  };
}

interface DuplicateSubject {
  urlKey: string;
  company: string;
  title: string;
  exceptId?: string;
}

/**
 * The same posting by link, or the same company and role. The app itself treats either as one job,
 * so this is a warning rather than a way to add a second row.
 */
async function duplicateCandidates(db: Db, subject: DuplicateSubject): Promise<ValidationDuplicate[]> {
  const company = subject.company.trim();
  const title = subject.title.trim();
  const filters = [];
  if (subject.urlKey) filters.push(eq(jobs.urlKey, subject.urlKey));
  if (company && title) {
    filters.push(
      and(
        sql`lower(btrim(${jobs.company})) = ${company.toLowerCase()}`,
        sql`lower(btrim(${jobs.title})) = ${title.toLowerCase()}`,
      ),
    );
  }
  if (!filters.length) return [];

  // Every row this query can return matches by link or by company and role, so the read stops at
  // the number the caller can use instead of gathering a wider page to filter.
  const rows = await db
    .select({ id: jobs.id, company: jobs.company, title: jobs.title, urlKey: jobs.urlKey })
    .from(jobs)
    .where(
      and(
        isNull(jobs.deletedAt),
        subject.exceptId ? ne(jobs.id, subject.exceptId) : undefined,
        or(...filters),
      ),
    )
    .limit(MAX_DUPLICATES);

  return rows.flatMap((row) => {
    const link = !!subject.urlKey && row.urlKey === subject.urlKey;
    const identity =
      !!company && !!title && norm(row.company) === norm(company) && norm(row.title) === norm(title);
    if (!link && !identity) return [];
    return [{
      id: row.id,
      company: row.company,
      title: row.title,
      matches: link ? ('link' as const) : ('company and role' as const),
    }];
  });
}

export interface JobPatch {
  company?: string;
  title?: string;
  location?: string;
  url?: string;
  notes?: string;
  /** Undefined keeps the current date; null clears it. */
  appliedAt?: Date | null;
}

export type EditOutcome =
  | { ok: true; job: JobDetail }
  | { ok: false; reason: 'not_found' | 'stale'; currentRevision?: number };

export type DeleteOutcome =
  | { ok: true; deletedAt: string }
  | { ok: false; reason: 'not_found' | 'stale'; currentRevision?: number };

/** Locks the row so a revision check and the write it guards cannot be split by another writer. */
async function lockedJob(tx: Db, id: string) {
  const [row] = await tx
    .select({
      id: jobs.id,
      company: jobs.company,
      title: jobs.title,
      location: jobs.location,
      url: jobs.url,
      notes: jobs.notes,
      salary: jobs.salary,
      arrangement: jobs.arrangement,
      tags: jobs.tags,
      favourite: jobs.favourite,
      appliedAt: jobs.appliedAt,
      updatedAt: jobs.updatedAt,
      revision: jobs.revision,
    })
    .from(jobs)
    .where(and(eq(jobs.id, id), isNull(jobs.deletedAt)))
    .for('update');
  return row;
}

/**
 * Applies only the fields the owner asked to change, provided the job is still at the revision
 * they were shown. The revision check runs under the same row lock as the write, and the job's
 * normal update path retimes a corrected application date.
 */
export function editJob(
  db: Db,
  id: string,
  expectedRevision: number,
  patch: JobPatch,
): Promise<EditOutcome> {
  return writeJobs(db, async (tx) => {
    const current = await lockedJob(tx, id);
    if (!current) return { ok: false, reason: 'not_found' };
    if (Number(current.revision) !== expectedRevision) {
      return { ok: false, reason: 'stale', currentRevision: Number(current.revision) };
    }
    const input: JobInput = {
      company: patch.company ?? current.company,
      title: patch.title ?? current.title,
      location: patch.location ?? current.location,
      url: patch.url ?? current.url,
      notes: patch.notes ?? current.notes,
      salary: current.salary,
      arrangement: current.arrangement,
      tags: current.tags,
      favourite: current.favourite,
      appliedAt: patch.appliedAt === undefined ? current.appliedAt : patch.appliedAt,
    };
    await updateJob(tx, id, input);
    const job = await readJob(tx, id);
    if (!job) return { ok: false, reason: 'not_found' };
    return { ok: true, job };
  });
}

/**
 * Soft-deletes the job, so the extension sync and a later restore still know about it. The revision
 * check and the marker commit together.
 */
export function softDeleteJob(db: Db, id: string, expectedRevision: number): Promise<DeleteOutcome> {
  return writeJobs(db, async (tx) => {
    const current = await lockedJob(tx, id);
    if (!current) return { ok: false, reason: 'not_found' };
    if (Number(current.revision) !== expectedRevision) {
      return { ok: false, reason: 'stale', currentRevision: Number(current.revision) };
    }
    // Same rule as deleteJob: a deletion is newer than every earlier edit.
    const at = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1));
    await markDeleted(tx, id, at);
    return { ok: true, deletedAt: at.toISOString() };
  });
}

/** Duplicate check before asking the owner, so a no-op add is never confirmed. */
export function addDuplicates(
  db: Db,
  input: Pick<JobInput, 'company' | 'title' | 'url'>,
): Promise<ValidationDuplicate[]> {
  return duplicateCandidates(db, {
    urlKey: input.url ? urlKey(input.url) : '',
    company: input.company,
    title: input.title,
  });
}

/** Adds through the app's own path, which checks for a twin again under the write lock. */
export function createJob(db: Db, input: JobInput, status: Status) {
  return addJob(db, input, status);
}
