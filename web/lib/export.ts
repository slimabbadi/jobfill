import { asc, eq, isNull } from 'drizzle-orm';
import { applicationsCsv } from '@shared/csv';
import type { Application } from '@shared/types';
import type { Db } from './db';
import { jobs, jobActivities, jobPrepNotes, jobReferences, statusEvents } from './db/schema';
import { hasJobReference, type JobReference } from './job-reference';
import type { ActivityKind } from './activity-kind';
import type { FollowUpTemplates } from './templates';

/** Its own format, so the extension's restore, which replaces the profile and resume, refuses it. */
export const EXPORT_FORMAT = 'jobfill-jobs';

/**
 * Version 2 adds each job's posting text and contacts, and its schedule. Version 3 adds each job's
 * interview preparation and the follow-up templates. Older files still import.
 */
export const EXPORT_VERSION = 3;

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

/** One round of interview preparation as it is exported: the words and when they were saved. */
export interface ExportedPrepNote {
  notes: string;
  questions: string;
  /** When it was saved. Identifies the entry when the same file is imported twice. */
  createdAt: number;
}

/** A job in a JSON export: the board's fields plus the web-only details and schedule, when saved. */
export type ExportedApplication = Application & {
  reference?: JobReference;
  activities?: ExportedActivity[];
  prepNotes?: ExportedPrepNote[];
};

/**
 * Every live job on the board with its notes, status history, posting text, contacts, schedule and
 * interview preparation. Deleted jobs, emails and everything the extension owns stay out.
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
      postingText: jobs.postingText,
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
    const prepNotes = await tx.select({
      jobId: jobPrepNotes.jobId, notes: jobPrepNotes.notes, questions: jobPrepNotes.questions,
      createdAt: jobPrepNotes.createdAt,
    }).from(jobPrepNotes)
      .innerJoin(jobs, eq(jobs.id, jobPrepNotes.jobId))
      .where(isNull(jobs.deletedAt))
      .orderBy(asc(jobPrepNotes.createdAt), asc(jobPrepNotes.id));

    const byJob = Map.groupBy(events, (event) => event.jobId);
    const byJobReference = new Map(references.filter(hasJobReference).map((row) => [row.jobId, row]));
    const byJobActivities = Map.groupBy(activities, (activity) => activity.jobId);
    const byJobPrepNotes = Map.groupBy(prepNotes, (note) => note.jobId);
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
      ...(byJobPrepNotes.has(job.id) && {
        prepNotes: (byJobPrepNotes.get(job.id) ?? []).map(({ notes, questions, createdAt }) => ({
          notes, questions, createdAt: createdAt.getTime(),
        })),
      }),
    }));
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export const exportJson = (applications: ExportedApplication[], now: Date, templates?: FollowUpTemplates) =>
  JSON.stringify(
    {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: now.toISOString(),
      // Only what the owner saved; the starter texts are not presented as their own.
      ...(templates && { templates }),
      applications,
    },
    null,
    2,
  );

// The byte order mark makes Excel read umlauts and other non-ASCII text as UTF-8.
export const exportCsv = (applications: Application[]) => `﻿${applicationsCsv(applications)}`;

export const exportFileName = (extension: 'json' | 'csv', now: Date) =>
  `jobfill-jobs-${now.toISOString().slice(0, 10)}.${extension}`;
