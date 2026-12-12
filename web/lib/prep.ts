import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from './db';
import { jobPrepNotes, jobs } from './db/schema';

/**
 * The owner's interview preparation: notes to reread and questions to ask. Each save is its own
 * entry, so preparing for a second interview never overwrites what was written for the first.
 * Web-only, like the schedule, and nothing here changes the job's status.
 */
export const PREP_LIMITS = { notes: 20_000, questions: 5_000 } as const;

/** Postgres text cannot hold NUL; other C0 controls would render as nothing and hide text. */
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const text = (limit: number) =>
  z.string({ error: 'These notes must be text.' })
    .transform((value) => value.replace(/\r\n?/g, '\n'))
    .superRefine((value, ctx) => {
      if (INVISIBLE.test(value)) {
        ctx.addIssue({ code: 'custom', message: 'Remove the invisible characters.' });
      } else if (value.length > limit) {
        ctx.addIssue({
          code: 'custom',
          message: `That is ${value.length.toLocaleString('en-US')} characters. Keep it to ${limit.toLocaleString('en-US')} or fewer.`,
        });
      }
    });

export const prepNoteInput = z
  .object({ notes: text(PREP_LIMITS.notes), questions: text(PREP_LIMITS.questions) })
  .refine((value) => value.notes.trim() !== '' || value.questions.trim() !== '', {
    error: 'Write a note or a question first.',
  });
export type PrepNoteInput = z.infer<typeof prepNoteInput>;

/** What the prep form sends, or one message saying what to fix. */
export function readPrepNote(form: FormData): { data: PrepNoteInput } | { message: string } {
  const parsed = prepNoteInput.safeParse({ notes: form.get('notes') ?? '', questions: form.get('questions') ?? '' });
  return parsed.success ? { data: parsed.data } : { message: parsed.error.issues[0].message };
}

/**
 * Every entry for one job, newest first, with only the columns the view draws. A job the owner
 * deleted reads as having no preparation left, like its schedule.
 */
export function listPrepNotes(db: Db, jobId: string) {
  return db.select({
    id: jobPrepNotes.id,
    notes: jobPrepNotes.notes,
    questions: jobPrepNotes.questions,
    createdAt: jobPrepNotes.createdAt,
    updatedAt: jobPrepNotes.updatedAt,
  }).from(jobPrepNotes)
    .innerJoin(jobs, eq(jobs.id, jobPrepNotes.jobId))
    .where(and(eq(jobPrepNotes.jobId, jobId), isNull(jobs.deletedAt)))
    .orderBy(desc(jobPrepNotes.createdAt), desc(jobPrepNotes.id));
}

/** Only a job the owner still tracks can be prepared for. */
async function liveJob(db: Db, jobId: string): Promise<boolean> {
  const [row] = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.id, jobId), isNull(jobs.deletedAt)));
  return !!row;
}

export async function addPrepNote(db: Db, jobId: string, input: PrepNoteInput): Promise<boolean> {
  if (!(await liveJob(db, jobId))) return false;
  const now = new Date();
  await db.insert(jobPrepNotes).values({ jobId, ...input, createdAt: now, updatedAt: now });
  return true;
}

/** Rewrites one entry, without touching the others or the job. */
export async function updatePrepNote(db: Db, jobId: string, id: string, input: PrepNoteInput): Promise<boolean> {
  if (!(await liveJob(db, jobId))) return false;
  const updated = await db.update(jobPrepNotes).set({ ...input, updatedAt: new Date() })
    .where(and(eq(jobPrepNotes.id, id), eq(jobPrepNotes.jobId, jobId)))
    .returning({ id: jobPrepNotes.id });
  return updated.length > 0;
}

export async function deletePrepNote(db: Db, jobId: string, id: string): Promise<boolean> {
  // A deleted job shows no preparation, so it cannot be changed through its old page either.
  if (!(await liveJob(db, jobId))) return false;
  const deleted = await db.delete(jobPrepNotes)
    .where(and(eq(jobPrepNotes.id, id), eq(jobPrepNotes.jobId, jobId)))
    .returning({ id: jobPrepNotes.id });
  return deleted.length > 0;
}

export type PrepNote = Awaited<ReturnType<typeof listPrepNotes>>[number];
