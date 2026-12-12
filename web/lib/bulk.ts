import { and, asc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import type { Status } from '@shared/types';
import { norm } from '@shared/text';
import type { Db } from './db';
import { emails, jobs } from './db/schema';
import { acceptEmail, addFoundJob, advanceFoundJob, KIND_STATUS } from './emails';
import { changeStatus, findDuplicate, markDeleted, writeJobs } from './jobs';
import { CHANNEL, notify } from './live';

/**
 * Bulk versions of the single-job and single-email actions. Each runs in one transaction, through
 * the same functions the single actions use, so job revisions and sync behave the same. Rows whose
 * state changed since the page was drawn are skipped, never overwritten. Every result carries what
 * an undo needs.
 */

/** The most ids or groups one request may carry. */
export const MAX_BULK = 500;

const bump = (job: { updatedAt: Date }, now = new Date()) => new Date(Math.max(now.getTime(), job.updatedAt.getTime() + 1));

export interface MovedJob {
  id: string;
  from: Status;
  to: Status;
  /** The date sent before the move, so undoing a move back to an unsent status keeps it. */
  appliedAt: number | null;
}

/** Moves jobs to one status. Jobs already there, or deleted since, are left alone. */
export function moveJobs(db: Db, ids: string[], to: Status): Promise<{ moved: MovedJob[] }> {
  return writeJobs(db, async (tx) => {
    const rows = await tx.select().from(jobs).where(and(inArray(jobs.id, ids), isNull(jobs.deletedAt)));
    const moved: MovedJob[] = [];
    for (const job of rows) {
      if (job.status === to) continue;
      const now = new Date();
      await changeStatus(tx, job, to, bump(job, now), now);
      moved.push({ id: job.id, from: job.status, to, appliedAt: job.appliedAt?.getTime() ?? null });
    }
    if (moved.length) await notify(tx, CHANNEL.changed);
    return { moved };
  });
}

async function revertMove(tx: Db, move: MovedJob): Promise<boolean> {
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, move.id));
  // Someone moved it again since: leave that newer choice alone.
  if (!job || job.deletedAt || job.status !== move.to) return false;
  const now = new Date();
  const changed = await changeStatus(tx, job, move.from, bump(job, now), now);
  const appliedAt = move.appliedAt === null ? null : new Date(move.appliedAt);
  if (changed.appliedAt?.getTime() !== appliedAt?.getTime()) {
    await tx.update(jobs).set({ appliedAt }).where(eq(jobs.id, job.id));
  }
  return true;
}

/** Puts moved jobs back, unless one has been moved again since. Returns how many went back. */
export function revertMoves(db: Db, moves: MovedJob[]): Promise<{ reverted: number }> {
  return writeJobs(db, async (tx) => {
    let reverted = 0;
    for (const move of moves) if (await revertMove(tx, move)) reverted++;
    if (reverted) await notify(tx, CHANNEL.changed);
    return { reverted };
  });
}

/** Deletes jobs the way deleteJob does, leaving a marker so a sync can't bring them back. */
export function deleteJobs(db: Db, ids: string[]): Promise<{ deleted: string[] }> {
  return writeJobs(db, async (tx) => {
    const rows = await tx.select().from(jobs).where(and(inArray(jobs.id, ids), isNull(jobs.deletedAt)));
    for (const job of rows) await markDeleted(tx, job.id, bump(job));
    if (rows.length) await notify(tx, CHANNEL.changed);
    return { deleted: rows.map((job) => job.id) };
  });
}

/**
 * Brings deleted jobs back with a newer update time, so a sync restores them in the extension too.
 * A job whose posting or company and role were added again since stays deleted, and a blank sync
 * tombstone is not a job to bring back.
 */
export function restoreJobs(db: Db, ids: string[]): Promise<{ restored: string[] }> {
  return writeJobs(db, async (tx) => {
    const rows = await tx.select().from(jobs).where(and(
      inArray(jobs.id, ids),
      or(ne(jobs.company, ''), ne(jobs.title, ''), ne(jobs.url, '')),
    ));
    const restored: string[] = [];
    for (const job of rows) {
      if (!job.deletedAt) continue;
      if (await findDuplicate(tx, job.urlKey, job.company, job.title)) continue;
      const updatedAt = new Date(Math.max(Date.now(), job.updatedAt.getTime() + 1));
      await tx.update(jobs).set({ deletedAt: null, updatedAt }).where(eq(jobs.id, job.id));
      restored.push(job.id);
    }
    if (restored.length) await notify(tx, CHANNEL.changed);
    return { restored };
  });
}

export interface ReplyDecision {
  emailId: string;
  jobId: string;
  /** The status the owner chose for the job. Null files the email and keeps the status. */
  status: Status | null;
}

export interface AcceptedReply {
  emailId: string;
  jobId: string;
  /** The job the email pointed at before it was filed. */
  previousJobId: string | null;
  /** The status this reply set. Null when it left the job's status alone. */
  moved: MovedJob | null;
}

/**
 * Files replies under the jobs the owner chose, and applies the statuses they chose. Replies
 * already decided elsewhere, and jobs deleted since, are skipped. Oldest first, so the newest
 * reply decides where a job ends up.
 */
export function acceptReplies(db: Db, decisions: ReplyDecision[]): Promise<{ accepted: AcceptedReply[]; skipped: number }> {
  return writeJobs(db, async (tx) => {
    const byEmail = new Map(decisions.map((d) => [d.emailId, d]));
    const waiting = await tx
      .select()
      .from(emails)
      .where(and(inArray(emails.id, [...byEmail.keys()]), eq(emails.state, 'pending')))
      .orderBy(asc(emails.receivedAt));
    const accepted: AcceptedReply[] = [];
    for (const email of waiting) {
      const { jobId, status } = byEmail.get(email.id)!;
      const [job] = await tx.select().from(jobs).where(and(eq(jobs.id, jobId), isNull(jobs.deletedAt)));
      if (!job) continue;
      const changes = !!status && status !== job.status;
      await acceptEmail(tx, email.id, jobId, status);
      accepted.push({
        emailId: email.id,
        jobId,
        previousJobId: email.jobId,
        moved: changes ? { id: jobId, from: job.status, to: status, appliedAt: job.appliedAt?.getTime() ?? null } : null,
      });
    }
    if (accepted.length) await notify(tx, CHANNEL.changed);
    return { accepted, skipped: decisions.length - accepted.length };
  });
}

/** Sends accepted replies back to Replies to check, and undoes the status each one set. */
export function undoAcceptedReplies(db: Db, items: AcceptedReply[]): Promise<{ restored: number }> {
  return writeJobs(db, async (tx) => {
    let restored = 0;
    // Last accepted, first undone: a job that moved twice goes back through both steps.
    for (const item of [...items].reverse()) {
      const back = await tx
        .update(emails)
        .set({ state: 'pending', jobId: item.previousJobId })
        .where(and(eq(emails.id, item.emailId), eq(emails.state, 'accepted'), eq(emails.jobId, item.jobId)))
        .returning({ id: emails.id });
      if (!back.length) continue;
      restored++;
      if (item.moved) await revertMove(tx, item.moved);
    }
    if (restored) await notify(tx, CHANNEL.changed);
    return { restored };
  });
}

/** Where an email waits for the owner: as a reply to check, or as a found application. */
export type Waiting = 'pending' | 'found';

/** Sets emails aside. Only emails still in the given state are touched. Returns the ones that were. */
export function ignoreEmails(db: Db, ids: string[], from: Waiting): Promise<{ ignored: string[] }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(emails)
      .set({ state: 'ignored' })
      .where(and(inArray(emails.id, ids), eq(emails.state, from)))
      .returning({ id: emails.id });
    if (rows.length) await notify(tx, CHANNEL.changed);
    return { ignored: rows.map((row) => row.id) };
  });
}

/**
 * Wakes ignored emails that are still ignored. The single guard every restore path shares, so an
 * email can never be restored twice and every count comes from what the write returned.
 */
function wakeIgnored(tx: Db, ids: string[], to: Waiting) {
  return tx
    .update(emails)
    .set({ state: to })
    .where(and(inArray(emails.id, ids), eq(emails.state, 'ignored')))
    .returning({ id: emails.id, company: emails.company, role: emails.role, kind: emails.kind, receivedAt: emails.receivedAt });
}

/** Undoes ignoreEmails. Only emails still ignored are touched. */
export async function restoreIgnored(db: Db, ids: string[], to: Waiting): Promise<{ restored: number }> {
  return db.transaction(async (tx) => {
    const rows = await wakeIgnored(tx, ids, to);
    if (rows.length) await notify(tx, CHANNEL.changed);
    return { restored: rows.length };
  });
}

/**
 * Brings applications ignored from Found in your email back. Each row only wakes while it is still
 * ignored, so running this twice restores nothing twice. A company and role already on the board
 * files the email under that job and moves its stage forward, instead of creating a second
 * application; otherwise the email waits in Found again.
 */
export function restoreIgnoredFound(db: Db, ids: string[]): Promise<{ restored: number; filed: number; advanced: number }> {
  return writeJobs(db, async (tx) => {
    const eligible = await tx.select({ id: emails.id }).from(emails).where(and(
      inArray(emails.id, ids),
      eq(emails.state, 'ignored'),
      ne(emails.company, ''),
      ne(emails.kind, 'unsorted'),
    ));
    if (!eligible.length) return { restored: 0, filed: 0, advanced: 0 };
    const rows = await wakeIgnored(tx, eligible.map((row) => row.id), 'found');
    const live = await tx.select({ id: jobs.id, company: jobs.company, title: jobs.title })
      .from(jobs).where(isNull(jobs.deletedAt));
    let filed = 0;
    let advanced = 0;
    for (const row of rows) {
      const company = norm(row.company);
      const role = norm(row.role);
      // The same narrow match adding a job uses: company and role together, nothing wider.
      const job = company && role
        ? live.find((candidate) => norm(candidate.company) === company && norm(candidate.title) === role)
        : undefined;
      if (!job) continue;
      const accepted = await tx.update(emails)
        .set({ state: 'accepted', jobId: job.id })
        .where(and(eq(emails.id, row.id), eq(emails.state, 'found')))
        .returning({ id: emails.id });
      if (!accepted.length) continue;
      filed++;
      if (await advanceFoundJob(tx, job.id, KIND_STATUS[row.kind], row.receivedAt)) advanced++;
    }
    await notify(tx, CHANNEL.changed);
    return { restored: rows.length, filed, advanced };
  });
}

export interface FoundGroup {
  ids: string[];
  company: string;
  role: string;
}

export interface AddedFound {
  /** The emails that were filed under the job. */
  ids: string[];
  jobId: string;
  /** False when the job was already on the board, so undoing must not delete it. */
  created: boolean;
}

/** Adds found applications to the board, one job per group. Groups already handled are skipped. */
export function addFoundGroups(db: Db, groups: FoundGroup[]): Promise<{ added: AddedFound[]; skipped: number }> {
  return writeJobs(db, async (tx) => {
    const added: AddedFound[] = [];
    for (const group of groups) {
      const live = await tx
        .select({ id: emails.id })
        .from(emails)
        .where(and(inArray(emails.id, group.ids), eq(emails.state, 'found')));
      const ids = live.map((row) => row.id);
      const job = ids.length ? await addFoundJob(tx, ids, group.company, group.role) : null;
      if (job) added.push({ ids, jobId: job.id, created: job.created });
    }
    if (added.length) await notify(tx, CHANNEL.changed);
    return { added, skipped: groups.length - added.length };
  });
}

/** Takes found applications off the board again. A job this added is deleted, unless a reply was filed under it since. */
export function undoAddedFound(db: Db, items: AddedFound[]): Promise<{ restored: number }> {
  return writeJobs(db, async (tx) => {
    let restored = 0;
    for (const item of items) {
      const back = await tx
        .update(emails)
        .set({ state: 'found', jobId: null })
        .where(and(inArray(emails.id, item.ids), eq(emails.state, 'accepted'), eq(emails.jobId, item.jobId)))
        .returning({ id: emails.id });
      if (!back.length) continue;
      restored++;
      if (!item.created) continue;
      const others = await tx.$count(emails, and(eq(emails.jobId, item.jobId), eq(emails.state, 'accepted')));
      const [job] = await tx.select().from(jobs).where(and(eq(jobs.id, item.jobId), isNull(jobs.deletedAt)));
      if (job && !others) await markDeleted(tx, job.id, bump(job));
    }
    if (restored) await notify(tx, CHANNEL.changed);
    return { restored };
  });
}
