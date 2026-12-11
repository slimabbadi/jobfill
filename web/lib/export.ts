import { asc, eq, isNull } from 'drizzle-orm';
import { applicationsCsv } from '@shared/csv';
import type { Application } from '@shared/types';
import type { Db } from './db';
import { jobs, statusEvents } from './db/schema';

/** Its own format, so the extension's restore, which replaces the profile and resume, refuses it. */
export const EXPORT_FORMAT = 'jobfill-jobs';

/** Every job on the board with its notes and status history. Deleted jobs and emails stay out. */
export function exportJobs(db: Db): Promise<Application[]> {
  return db.transaction(async (tx) => {
    const rows = await tx.select({
      id: jobs.id,
      company: jobs.company,
      title: jobs.title,
      location: jobs.location,
      url: jobs.url,
      urlKey: jobs.urlKey,
      source: jobs.source,
      status: jobs.status,
      notes: jobs.notes,
      appliedAt: jobs.appliedAt,
      createdAt: jobs.createdAt,
      updatedAt: jobs.updatedAt,
    }).from(jobs).where(isNull(jobs.deletedAt)).orderBy(asc(jobs.createdAt), asc(jobs.id));
    const events = await tx.select({ jobId: statusEvents.jobId, status: statusEvents.status, at: statusEvents.at })
      .from(statusEvents)
      .innerJoin(jobs, eq(jobs.id, statusEvents.jobId))
      .where(isNull(jobs.deletedAt))
      .orderBy(asc(statusEvents.at), asc(statusEvents.id));
    const byJob = Map.groupBy(events, (event) => event.jobId);
    return rows.map(({ appliedAt, createdAt, updatedAt, ...job }) => ({
      ...job,
      ...(appliedAt && { appliedAt: appliedAt.getTime() }),
      createdAt: createdAt.getTime(),
      updatedAt: updatedAt.getTime(),
      history: (byJob.get(job.id) ?? []).map(({ status, at }) => ({ status, at: at.getTime() })),
    }));
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export const exportJson = (applications: Application[], now: Date) =>
  JSON.stringify({ format: EXPORT_FORMAT, version: 1, exportedAt: now.toISOString(), applications }, null, 2);

// The byte order mark makes Excel read umlauts and other non-ASCII text as UTF-8.
export const exportCsv = (applications: Application[]) => `﻿${applicationsCsv(applications)}`;

export const exportFileName = (extension: 'json' | 'csv', now: Date) =>
  `jobfill-jobs-${now.toISOString().slice(0, 10)}.${extension}`;
