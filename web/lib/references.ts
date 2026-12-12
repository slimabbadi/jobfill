import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from './db';
import { jobs, jobReferences } from './db/schema';
import { CHANNEL, notify } from './live';
import { hasJobReference, type JobReference } from './job-reference';

/** The saved posting text and contacts for one job, or null when the job has neither. */
export async function readJobReference(db: Db, jobId: string): Promise<JobReference | null> {
  const [row] = await db
    .select({ description: jobReferences.description, contacts: jobReferences.contacts })
    .from(jobReferences)
    .where(eq(jobReferences.jobId, jobId));
  // Only a value worth showing is returned, so a stray empty row reads as "nothing saved".
  return row && hasJobReference(row) ? { description: row.description, contacts: row.contacts } : null;
}

/**
 * Stores the complete value for one job: a description, contacts, both, or neither. Clearing
 * removes the row instead of leaving an empty one. The job's revision is never touched, so the
 * extension's sync never carries these details. Returns false when the job is gone, so nothing is
 * saved behind a job the owner deleted.
 */
export async function saveJobReference(db: Db, jobId: string, value: JobReference): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [job] = await tx.select({ id: jobs.id }).from(jobs)
      .where(and(eq(jobs.id, jobId), isNull(jobs.deletedAt)));
    if (!job) return false;
    if (!hasJobReference(value)) {
      await tx.delete(jobReferences).where(eq(jobReferences.jobId, jobId));
    } else {
      const now = new Date();
      await tx.insert(jobReferences)
        .values({ jobId, description: value.description, contacts: value.contacts, updatedAt: now })
        .onConflictDoUpdate({
          target: jobReferences.jobId,
          set: { description: value.description, contacts: value.contacts, updatedAt: now },
        });
    }
    // Open pages redraw the panel with what is saved now.
    await notify(tx, CHANNEL.changed);
    return true;
  });
}
