import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { urlKey } from '@shared/job';
import { norm } from '@shared/text';
import type { Db } from './db';
import { emails, jobs, statusEvents } from './db/schema';

const newId = () => crypto.randomUUID();
const isSent = (status: Status) => status !== 'saved' && status !== 'filled';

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

export async function getJob(db: Db, id: string) {
  const [job] = await db.select().from(jobs).where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
  if (!job) return undefined;
  const [events, mail] = await Promise.all([
    db.select().from(statusEvents).where(eq(statusEvents.jobId, id)),
    db.select().from(emails).where(and(eq(emails.jobId, id), eq(emails.state, 'accepted'))),
  ]);
  return { job, events, emails: mail };
}

/** Returns the id of a job already tracked under this link or company and role, if there is one. */
export async function addJob(db: Db, input: JobInput, status: Status): Promise<{ id: string; existed: boolean }> {
  const key = input.url ? urlKey(input.url) : '';
  const twin = (await listJobs(db)).find(
    (j) =>
      (key && j.urlKey === key) ||
      (input.company && input.title && norm(j.company) === norm(input.company) && norm(j.title) === norm(input.title)),
  );
  if (twin) return { id: twin.id, existed: true };

  const id = newId();
  const now = new Date();
  await db.transaction(async (tx) => {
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
  });
  return { id, existed: false };
}

export async function updateJob(db: Db, id: string, input: JobInput): Promise<void> {
  await db
    .update(jobs)
    .set({ ...input, urlKey: input.url ? urlKey(input.url) : '', updatedAt: new Date() })
    .where(eq(jobs.id, id));
}

export async function setStatus(db: Db, id: string, status: Status, at = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const [job] = await tx.select().from(jobs).where(and(eq(jobs.id, id), isNull(jobs.deletedAt))).for('update');
    if (!job || job.status === status) return;
    const appliedAt = isSent(status) ? (job.appliedAt ?? at) : null;
    await tx.update(jobs).set({ status, appliedAt, updatedAt: new Date() }).where(eq(jobs.id, id));
    await tx.insert(statusEvents).values({ id: newId(), jobId: id, status, at });
  });
}

export async function deleteJob(db: Db, id: string): Promise<void> {
  const now = new Date();
  await db.update(jobs).set({ deletedAt: now, updatedAt: now }).where(eq(jobs.id, id));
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
  await db.transaction(async (tx) => {
    for (const { history, appliedAt, ...job } of backup) {
      const safeUrl = /^https?:\/\//i.test(job.url) ? job.url : '';
      const inserted = await tx
        .insert(jobs)
        .values({ ...job, url: safeUrl, appliedAt: appliedAt ?? null })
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
