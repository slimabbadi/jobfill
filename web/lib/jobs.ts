import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { urlKey } from '@shared/job';
import { norm } from '@shared/text';
import { activityFile, type ActivityFile } from './activities';
import type { Db } from './db';
import { emails, jobAliases, jobActivities, jobs, jobReferences, statusEvents } from './db/schema';
import { hasJobReference, jobReferenceSchema, type JobReference } from './job-reference';

const newId = () => crypto.randomUUID();
const isSent = (status: Status) => status !== 'saved' && status !== 'filled';

export function writeJobs<T>(db: Db, write: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    // Keep revision order equal to commit order, so a pull cannot skip an uncommitted write.
    await tx.execute(sql`select pg_advisory_xact_lock(45121, 1)`);
    return write(tx);
  });
}

export async function resolveJobId(db: Db, id: string): Promise<string> {
  const [alias] = await db.select({ id: jobAliases.jobId }).from(jobAliases).where(eq(jobAliases.id, id));
  return alias?.id ?? id;
}

export async function findDuplicate(db: Db, key: string, company: string, title: string) {
  return (await listJobs(db)).find(
    (j) => (key && j.urlKey === key) ||
      (company && title && norm(j.company) === norm(company) && norm(j.title) === norm(title)),
  );
}

export const jobInput = z.object({
  company: z.string().trim().max(200),
  title: z.string().trim().max(300),
  location: z.string().trim().max(200),
  // Rendered as a link, so nothing but http(s).
  url: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]),
  notes: z.string().max(20_000),
  appliedAt: z.date().nullable(),
});
export type JobInput = z.infer<typeof jobInput>;

export function listJobs(db: Db) {
  return db.select().from(jobs).where(isNull(jobs.deletedAt)).orderBy(desc(jobs.updatedAt));
}

/** The board and Today need searchable job fields and only metadata from linked mail. */
export function listJobCards(db: Db) {
  const mail = db.select({
    jobId: emails.jobId,
    subjects: sql<string[]>`array_agg(${emails.subject})`.as('subjects'),
    latest: sql`max(${emails.receivedAt})`.mapWith(emails.receivedAt).as('latest'),
    disputed: sql<boolean>`bool_or(${emails.wordsKind} is distinct from ${emails.kind} and ${emails.wordsKind} is not null)`.as('disputed'),
  }).from(emails).where(and(sql`${emails.jobId} is not null`, inArray(emails.state, ['accepted', 'pending'])))
    .groupBy(emails.jobId).as('job_mail');
  return db.select({
    id: jobs.id, company: jobs.company, title: jobs.title, location: jobs.location,
    source: jobs.source, status: jobs.status, notes: jobs.notes, appliedAt: jobs.appliedAt, createdAt: jobs.createdAt,
    updatedAt: sql`greatest(${jobs.updatedAt}, ${mail.latest})`.mapWith(jobs.updatedAt),
    subjects: mail.subjects, disputed: mail.disputed, latestEmail: mail.latest,
  }).from(jobs).leftJoin(mail, eq(mail.jobId, jobs.id)).where(isNull(jobs.deletedAt)).orderBy(desc(jobs.updatedAt), jobs.id);
}

export function jobCard(row: Awaited<ReturnType<typeof listJobCards>>[number]) {
  const { appliedAt, createdAt, updatedAt, subjects, disputed, latestEmail, ...job } = row;
  return {
    ...job, appliedAt: appliedAt?.getTime() ?? null, createdAt: createdAt.getTime(), updatedAt: updatedAt.getTime(),
    receivedAt: latestEmail?.getTime(), text: subjects ?? [], hasReplies: !!subjects?.length, disputed: disputed ?? false,
  };
}

export async function getJob(db: Db, id: string) {
  const [job] = await db.select({
    id: jobs.id, company: jobs.company, title: jobs.title, location: jobs.location, url: jobs.url,
    notes: jobs.notes, status: jobs.status, createdAt: jobs.createdAt, appliedAt: jobs.appliedAt,
  }).from(jobs).where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
  if (!job) return undefined;
  const [events, mail] = await Promise.all([
    db.select({ id: statusEvents.id, status: statusEvents.status, at: statusEvents.at }).from(statusEvents).where(eq(statusEvents.jobId, id)),
    db.select({ id: emails.id, from: emails.from, subject: emails.subject, excerpt: emails.excerpt, receivedAt: emails.receivedAt })
      .from(emails).where(and(eq(emails.jobId, id), eq(emails.state, 'accepted'))),
  ]);
  return { job, events, emails: mail };
}

/** Returns the id of a job already tracked under this link or company and role, if there is one. */
export function addJob(db: Db, input: JobInput, status: Status): Promise<{ id: string; existed: boolean }> {
  const key = input.url ? urlKey(input.url) : '';
  return writeJobs(db, async (tx) => {
    const twin = await findDuplicate(tx, key, input.company, input.title);
    if (twin) return { id: twin.id, existed: true };
    const id = newId();
    const now = new Date();
    await tx.insert(jobs).values({
      ...input,
      id,
      status,
      urlKey: key,
      source: input.url ? new URL(input.url).hostname.replace(/^www\./, '') : '',
      appliedAt: isSent(status) ? (input.appliedAt ?? now) : null,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(statusEvents).values({ id: newId(), jobId: id, status, at: now });
    return { id, existed: false };
  });
}

export async function updateJob(db: Db, id: string, input: JobInput): Promise<void> {
  await writeJobs(db, async (tx) => {
    await tx.update(jobs)
      .set({
        ...input,
        urlKey: input.url ? urlKey(input.url) : '',
        updatedAt: sql`greatest(clock_timestamp(), ${jobs.updatedAt} + interval '1 millisecond')`,
      })
      .where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
  });
}

export async function setStatus(db: Db, id: string, status: Status, at?: Date): Promise<void> {
  await writeJobs(db, async (tx) => {
    const [job] = await tx.select().from(jobs).where(eq(jobs.id, id));
    if (!job || job.deletedAt || job.status === status) return;
    const now = new Date();
    const updatedAt = new Date(Math.max(now.getTime(), job.updatedAt.getTime() + 1));
    await changeStatus(tx, job, status, updatedAt, at ?? now);
  });
}

export async function changeStatus(db: Db, job: typeof jobs.$inferSelect, status: Status, updatedAt: Date, at = updatedAt) {
  const appliedAt = isSent(status) ? (job.appliedAt ?? at) : null;
  const [changed] = await db.update(jobs).set({ status, appliedAt, updatedAt }).where(eq(jobs.id, job.id)).returning();
  await db.insert(statusEvents).values({ id: newId(), jobId: job.id, status, at });
  return changed;
}

export async function deleteJob(db: Db, id: string): Promise<void> {
  await writeJobs(db, async (tx) => {
    const [job] = await tx.select({ updatedAt: jobs.updatedAt }).from(jobs)
      .where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
    if (job) await markDeleted(tx, id, new Date(Math.max(Date.now(), job.updatedAt.getTime() + 1)));
  });
}

export async function markDeleted(db: Db, id: string, at: Date) {
  const [deleted] = await db.update(jobs).set({ deletedAt: at, updatedAt: at }).where(eq(jobs.id, id)).returning();
  return deleted;
}

const time = z.number().transform((ms) => new Date(ms));
export const backupJobs = z.array(
  z.object({
    id: z.string().min(1),
    company: z.string(),
    title: z.string(),
    location: z.string().default(''),
    url: z.string().default(''),
    urlKey: z.string().default(''),
    source: z.string().default(''),
    status: z.enum(STATUSES),
    appliedAt: time.optional(),
    createdAt: time,
    updatedAt: time,
    notes: z.string().default(''),
    history: z.array(z.object({ status: z.enum(STATUSES), at: time })).default([]),
    // Version 2 files also carry each job's posting text, contacts and schedule.
    reference: jobReferenceSchema.optional(),
    activities: z.array(activityFile).max(500).default([]),
  }),
);

/**
 * A backup can name a job this server already tracks, under this id, an alias or a duplicate link.
 * Its posting text and schedule still belong with that live job: the reference fills in only when
 * none is saved, and activities are added only when no identical item exists. Nothing the owner
 * already saved is overwritten, and importing the same file twice changes nothing.
 */
async function attachExtras(
  db: Db,
  jobId: string,
  reference: JobReference | undefined,
  activities: ActivityFile[],
): Promise<boolean> {
  if (!reference && !activities.length) return false;
  const [job] = await db.select({ id: jobs.id }).from(jobs)
    .where(and(eq(jobs.id, jobId), isNull(jobs.deletedAt)));
  if (!job) return false;
  let changed = false;
  const now = new Date();
  // An empty reference in the file is nothing to fill in; storing it would claim the row
  // and block a later, real one, besides leaving a row the panel reads as "nothing saved".
  if (hasJobReference(reference)) {
    const [saved] = await db.select({ jobId: jobReferences.jobId }).from(jobReferences)
      .where(eq(jobReferences.jobId, jobId));
    if (!saved) {
      await db.insert(jobReferences).values({ jobId, ...reference, updatedAt: now });
      changed = true;
    }
  }
  if (activities.length) {
    const existing = await db.select({
      kind: jobActivities.kind, day: jobActivities.day, time: jobActivities.time, notes: jobActivities.notes,
    }).from(jobActivities).where(eq(jobActivities.jobId, jobId));
    const seen = new Set(existing.map((a) => [a.kind, a.day, a.time ?? '', a.notes].join('\n')));
    const fresh = activities.flatMap((a) => {
      const key = [a.kind, a.day, a.time ?? '', a.notes].join('\n');
      if (seen.has(key)) return [];
      seen.add(key);
      // An open item arrives as null (or with the field left out) and stays open: null stays null.
      return [{
        jobId, kind: a.kind, day: a.day, time: a.time, notes: a.notes,
        completedAt: a.completedAt != null ? new Date(a.completedAt) : null,
        createdAt: now, updatedAt: now,
      }];
    });
    if (fresh.length) {
      await db.insert(jobActivities).values(fresh);
      changed = true;
    }
  }
  return changed;
}

/** Adds jobs from a backup. Jobs already here are left alone, so importing twice is safe. */
export async function importJobs(
  db: Db,
  backup: z.infer<typeof backupJobs>,
): Promise<{ added: number; skipped: number; filled: number }> {
  let added = 0;
  let filled = 0;
  await writeJobs(db, async (tx) => {
    for (const { history, appliedAt, reference, activities, ...job } of backup) {
      const safeUrl = /^https?:\/\//i.test(job.url) ? job.url : '';
      const key = safeUrl ? urlKey(safeUrl) : '';
      const knownId = await resolveJobId(tx, job.id);
      if (knownId !== job.id) {
        if (await attachExtras(tx, knownId, reference, activities)) filled++;
        continue;
      }
      const [existing] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, job.id));
      if (existing) {
        if (await attachExtras(tx, job.id, reference, activities)) filled++;
        continue;
      }
      const twin = await findDuplicate(tx, key, job.company, job.title);
      if (twin) {
        await tx.insert(jobAliases).values({ id: job.id, jobId: twin.id });
        if (await attachExtras(tx, twin.id, reference, activities)) filled++;
        continue;
      }
      const inserted = await tx
        .insert(jobs)
        .values({ ...job, url: safeUrl, urlKey: key, appliedAt: appliedAt ?? null })
        .onConflictDoNothing()
        .returning({ id: jobs.id });
      if (!inserted.length) continue;
      added++;
      if (history.length) {
        await tx.insert(statusEvents).values(history.map((h) => ({ id: newId(), jobId: job.id, ...h })));
      }
      if (hasJobReference(reference)) {
        await tx.insert(jobReferences).values({ jobId: job.id, ...reference, updatedAt: new Date() });
      }
      if (activities.length) {
        const now = new Date();
        await tx.insert(jobActivities).values(activities.map((a) => ({
          jobId: job.id, kind: a.kind, day: a.day, time: a.time, notes: a.notes,
          completedAt: a.completedAt != null ? new Date(a.completedAt) : null,
          createdAt: now, updatedAt: now,
        })));
      }
    }
  });
  return { added, skipped: backup.length - added, filled };
}
