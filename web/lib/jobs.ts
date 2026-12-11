import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { urlKey } from '@shared/job';
import { norm } from '@shared/text';
import type { Db } from './db';
import { emails, jobAliases, jobs, statusEvents } from './db/schema';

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
  }),
);

/** Adds jobs from an extension backup. Jobs already here are left alone, so importing twice is safe. */
export async function importJobs(db: Db, backup: z.infer<typeof backupJobs>): Promise<{ added: number; skipped: number }> {
  let added = 0;
  await writeJobs(db, async (tx) => {
    for (const { history, appliedAt, ...job } of backup) {
      const safeUrl = /^https?:\/\//i.test(job.url) ? job.url : '';
      const key = safeUrl ? urlKey(safeUrl) : '';
      const knownId = await resolveJobId(tx, job.id);
      if (knownId !== job.id) continue;
      const [existing] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, job.id));
      if (existing) continue;
      const twin = await findDuplicate(tx, key, job.company, job.title);
      if (twin) {
        await tx.insert(jobAliases).values({ id: job.id, jobId: twin.id });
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
    }
  });
  return { added, skipped: backup.length - added };
}
