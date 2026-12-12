import { asc, eq, isNull } from 'drizzle-orm';
import { applicationsCsv } from '@shared/csv';
import type { Application, Arrangement } from '@shared/types';
import type { Db } from './db';
import { jobs, jobActivities, jobReferences, statusEvents } from './db/schema';
import { hasJobReference, type JobReference } from './job-reference';
import type { ActivityKind } from './activity-kind';

/** Its own format, so the extension's restore, which replaces the profile and resume, refuses it. */
export const EXPORT_FORMAT = 'jobfill-jobs';

/** Version 2 adds each job's posting text and contacts, and its schedule. Version 1 files still import. */
export const EXPORT_VERSION = 2;

/** One scheduled item as it is exported: the fields the import takes back, with the done moment. */
export interface ExportedActivity {
  kind: ActivityKind;
  /** Calendar day, 2026-12-14. */
  day: string;
  /** Wall-clock time as entered, 14:30. Interviews only. */
  time: string | null;
  notes: string;
  /** When the owner marked it done, if they did. */
  completedAt: number | null;
}

/**
 * A job in a JSON export: the board's fields plus the web-only details and schedule, when saved.
 * Salary, arrangement, tags and favourite are web-side too, so they travel in the file but never
 * in a sync change.
 */
export type ExportedApplication = Application & {
  salary: string;
  arrangement: Arrangement | null;
  tags: string[];
  favourite: boolean;
  reference?: JobReference;
  activities?: ExportedActivity[];
};

/**
 * Every live job on the board with its notes, status history, posting text, contacts and schedule.
 * Deleted jobs, emails and everything the extension owns stay out.
 */
export function exportJobs(db: Db): Promise<ExportedApplication[]> {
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
      salary: jobs.salary,
      arrangement: jobs.arrangement,
      tags: jobs.tags,
      favourite: jobs.favourite,
      appliedAt: jobs.appliedAt,
      createdAt: jobs.createdAt,
      updatedAt: jobs.updatedAt,
    }).from(jobs).where(isNull(jobs.deletedAt)).orderBy(asc(jobs.createdAt), asc(jobs.id));
    const events = await tx.select({ jobId: statusEvents.jobId, status: statusEvents.status, at: statusEvents.at })
      .from(statusEvents)
      .innerJoin(jobs, eq(jobs.id, statusEvents.jobId))
      .where(isNull(jobs.deletedAt))
      .orderBy(asc(statusEvents.at), asc(statusEvents.id));
    // Web-only details: one narrow query each, joined so deleted jobs take nothing with them.
    const references = await tx.select({
      jobId: jobReferences.jobId, description: jobReferences.description, contacts: jobReferences.contacts,
    }).from(jobReferences)
      .innerJoin(jobs, eq(jobs.id, jobReferences.jobId))
      .where(isNull(jobs.deletedAt));
    const activities = await tx.select({
      jobId: jobActivities.jobId, kind: jobActivities.kind, day: jobActivities.day, time: jobActivities.time,
      notes: jobActivities.notes, completedAt: jobActivities.completedAt,
    }).from(jobActivities)
      .innerJoin(jobs, eq(jobs.id, jobActivities.jobId))
      .where(isNull(jobs.deletedAt))
      .orderBy(asc(jobActivities.day), asc(jobActivities.time), asc(jobActivities.completedAt));

    const byJob = Map.groupBy(events, (event) => event.jobId);
    const byJobReference = new Map(references.filter(hasJobReference).map((row) => [row.jobId, row]));
    const byJobActivities = Map.groupBy(activities, (activity) => activity.jobId);
    return rows.map(({ appliedAt, createdAt, updatedAt, ...job }) => ({
      ...job,
      ...(appliedAt && { appliedAt: appliedAt.getTime() }),
      createdAt: createdAt.getTime(),
      updatedAt: updatedAt.getTime(),
      history: (byJob.get(job.id) ?? []).map(({ status, at }) => ({ status, at: at.getTime() })),
      ...(byJobReference.has(job.id) && {
        reference: {
          description: byJobReference.get(job.id)!.description,
          contacts: byJobReference.get(job.id)!.contacts,
        },
      }),
      ...(byJobActivities.has(job.id) && {
        activities: (byJobActivities.get(job.id) ?? []).map(({ kind, day, time, notes, completedAt }) => ({
          kind, day, time, notes,
          completedAt: completedAt?.getTime() ?? null,
        })),
      }),
    }));
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export const exportJson = (applications: ExportedApplication[], now: Date) =>
  JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: now.toISOString(), applications }, null, 2);

// The byte order mark makes Excel read umlauts and other non-ASCII text as UTF-8.
export const exportCsv = (applications: Application[]) => `﻿${applicationsCsv(applications)}`;

export const exportFileName = (extension: 'json' | 'csv', now: Date) =>
  `jobfill-jobs-${now.toISOString().slice(0, 10)}.${extension}`;
