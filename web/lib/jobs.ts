import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { urlKey } from '@shared/job';
import { norm } from '@shared/text';
import { activityFile, type ActivityFile } from './activities';
import type { Db } from './db';
import { emails, jobAliases, jobActivities, jobs, jobReferences, statusEvents, supersededStatusEvents } from './db/schema';
import { dayMoment, dayOf } from './dates';
import { hasJobReference, jobReferenceSchema, type JobReference } from './job-reference';
import { CHANNEL, notify } from './live';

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

/**
 * The live jobs one add would sit beside: company and role both match, normalised. Nothing wider,
 * so another role at the same company is its own job and its own application. Empty halves never
 * match, and deleted jobs never do.
 */
export async function similarJobs(db: Db, company: string, title: string) {
  const wanted = { company: norm(company), title: norm(title) };
  if (!wanted.company || !wanted.title) return [];
  const rows = await db
    .select({ id: jobs.id, company: jobs.company, title: jobs.title, status: jobs.status })
    .from(jobs)
    .where(isNull(jobs.deletedAt));
  return rows.filter((job) => norm(job.company) === wanted.company && norm(job.title) === wanted.title);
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
  const [events, mail, blocked] = await Promise.all([
    db.select({ id: statusEvents.id, status: statusEvents.status, at: statusEvents.at }).from(statusEvents).where(eq(statusEvents.jobId, id)),
    db.select({ id: emails.id, from: emails.from, subject: emails.subject, excerpt: emails.excerpt, receivedAt: emails.receivedAt })
      .from(emails).where(and(eq(emails.jobId, id), eq(emails.state, 'accepted'))),
    supersededEvents(db, id),
  ]);
  return { job, events, emails: mail, undo: latestStatusChange(job, events, blocked.undoneAt) };
}

/**
 * Adds a job. The date sent is an exact instant: a date-only field is turned into its day at the
 * input boundary (the form and MCP both use `dayMoment`), and every stored value is read back with
 * `dayOf`. Returns the id of a job already tracked under this link or company and role, if there is one.
 * `allowDuplicate` keeps a second application at the same company and role on purpose, once the
 * owner has seen the similar job; the same posting link is still never tracked twice.
 */
export function addJob(
  db: Db,
  input: JobInput,
  status: Status,
  now = new Date(),
  allowDuplicate = false,
): Promise<{ id: string; existed: boolean }> {
  const key = input.url ? urlKey(input.url) : '';
  return writeJobs(db, async (tx) => {
    const twin = allowDuplicate
      ? (key ? (await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.urlKey, key), isNull(jobs.deletedAt))).limit(1))[0] : undefined)
      : await findDuplicate(tx, key, input.company, input.title);
    if (twin) return { id: twin.id, existed: true };
    const id = newId();
    const appliedAt = isSent(status) ? (input.appliedAt ?? now) : null;
    await tx.insert(jobs).values({
      ...input,
      id,
      status,
      urlKey: key,
      source: input.url ? new URL(input.url).hostname.replace(/^www\./, '') : '',
      appliedAt,
      createdAt: now,
      updatedAt: now,
    });
    // "Applied" starts when the application was sent, not when it was added here: Gmail's found
    // applications and the owner's own date both know that day, and the timeline must match it.
    const at = status === 'applied' ? (appliedAt ?? now) : now;
    await tx.insert(statusEvents).values({ id: newId(), jobId: id, status, at });
    return { id, existed: false };
  });
}

/** The statuses a reply brings; their date can be corrected by the owner. */
const RESPONSE_STATUSES: Status[] = ['interviewing', 'offer', 'rejected'];

type TimedEvent = { id: string; status: Status; at: Date };
type AppliedEvent = TimedEvent;

/** A narrow per-job answer to "which timestamps did the server already move away from?". */
export interface BlockedEvents {
  keys: Set<string>;
  /** Exact moments of a superseded date sent. */
  appliedAt: Set<number>;
  /** Days of a corrected date sent, for a device that stores the same day at a different time. */
  appliedDays: Set<string>;
  /** The newest moment an undo took back, so a second undo is refused. */
  undoneAt: Date | null;
}

const eventKey = (status: Status, at: Date | number) =>
  `${status}:${typeof at === 'number' ? at : at.getTime()}`;

/** Reads the timestamps the server moved away from for one job: one indexed lookup by job id. */
export async function supersededEvents(db: Db, jobId: string): Promise<BlockedEvents> {
  const rows = await db
    .select({ status: supersededStatusEvents.status, at: supersededStatusEvents.at, reason: supersededStatusEvents.reason })
    .from(supersededStatusEvents)
    .where(eq(supersededStatusEvents.jobId, jobId));
  const applied = rows.filter((row) => row.status === 'applied');
  // Only a corrected date blocks the whole day; an undone event blocks that one moment, so the
  // same day can be applied again with its own date.
  const corrected = applied.filter((row) => row.reason === 'corrected');
  const undone = rows.filter((row) => row.reason === 'undone');
  return {
    keys: new Set(rows.map((row) => eventKey(row.status, row.at))),
    appliedAt: new Set(applied.map((row) => row.at.getTime())),
    appliedDays: new Set(corrected.map((row) => dayOf(row.at))),
    undoneAt: undone.reduce<Date | null>((newest, row) => (!newest || row.at > newest ? row.at : newest), null),
  };
}

/** Remembers a timestamp the server moved away from, so a stale sync push cannot add it back. */
export async function supersede(
  db: Db,
  jobId: string,
  events: { status: Status; at: Date }[],
  reason: 'corrected' | 'undone' = 'corrected',
): Promise<void> {
  // The same old moment can be named by both the job's date and its event; write it once.
  const unique = [...new Map(events.map((event) => [eventKey(event.status, event.at), event])).values()];
  if (!unique.length) return;
  await db
    .insert(supersededStatusEvents)
    .values(unique.map(({ status, at }) => ({ jobId, status, at, reason })))
    .onConflictDoNothing();
}

const byTime = (a: TimedEvent, b: TimedEvent) =>
  a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const sameMoment = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) < 1000;

/**
 * The applied event the job's own date came from: the event exactly at `from`, or the one old add
 * left at the job's creation time while the job kept the date of its first email. Anything else is
 * history the owner or a later import built, and guessing would move the wrong application.
 */
function appliedEventToMove(
  job: { createdAt: Date },
  applied: AppliedEvent[],
  from: Date | null,
): AppliedEvent | undefined {
  const exact = from ? applied.filter((event) => event.at.getTime() === from.getTime()) : [];
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const created = applied.filter((event) => sameMoment(event.at, job.createdAt));
  return created.length === 1 ? created[0] : undefined;
}

/**
 * The moment a corrected response event fits: on the owner's day, between the events around it.
 * A day before the previous event or after the next one is out of order and is refused.
 */
function placeResponse(events: TimedEvent[], targetId: string, day: string, now: Date): Date | undefined {
  const ordered = [...events].sort(byTime);
  const index = ordered.findIndex((event) => event.id === targetId);
  if (index < 0) return undefined;
  const prev = ordered[index - 1];
  const next = ordered[index + 1];
  if (prev && dayOf(prev.at) > day) return undefined;
  if (next && dayOf(next.at) < day) return undefined;
  let at = dayMoment(day, now);
  // Two date-only events on one day would land on the same noon; nudge this one past the earlier.
  if (prev && dayOf(prev.at) === day && at <= prev.at) at = new Date(prev.at.getTime() + 1);
  if (next && dayOf(next.at) === day && at >= next.at) at = new Date(next.at.getTime() - 1);
  if (dayOf(at) !== day) return undefined;
  if (prev && at <= prev.at) return undefined;
  if (next && at >= next.at) return undefined;
  return at;
}

/** Same-day neighbours are respected when the application date moves; other days are the owner's call. */
function placeApplied(events: TimedEvent[], targetId: string, at: Date): Date {
  const ordered = [...events].sort(byTime);
  const index = ordered.findIndex((event) => event.id === targetId);
  if (index < 0) return at;
  const prev = ordered[index - 1];
  const next = ordered[index + 1];
  const day = dayOf(at);
  let placed = at;
  if (prev && dayOf(prev.at) === day && placed <= prev.at) placed = new Date(prev.at.getTime() + 1);
  if (next && dayOf(next.at) === day && placed >= next.at) placed = new Date(next.at.getTime() - 1);
  // A neighbour exactly at midnight leaves no room earlier that day; keep the day the owner chose.
  return dayOf(placed) === day ? placed : at;
}

/**
 * Moves the applied event `from` names to a new date, and forgets the old moment so a sync push
 * still carrying it cannot bring it back. Other statuses keep their dates, and a second application
 * stays where it is; without an exact or unambiguous match, only the old job date is forgotten.
 */
async function retimeAppliedEvent(
  db: Db,
  job: { id: string; createdAt: Date },
  from: Date | null,
  to: Date,
): Promise<boolean> {
  const events = await db
    .select({ id: statusEvents.id, status: statusEvents.status, at: statusEvents.at })
    .from(statusEvents)
    .where(eq(statusEvents.jobId, job.id))
    .orderBy(asc(statusEvents.at), asc(statusEvents.id));
  const target = appliedEventToMove(job, events.filter((event) => event.status === 'applied'), from);
  if (!target) {
    // No event to move, but the old job date is still superseded and must not come back.
    if (from) await supersede(db, job.id, [{ status: 'applied', at: from }]);
    return false;
  }
  const at = placeApplied(events, target.id, to);
  if (at.getTime() === target.at.getTime()) {
    if (from && from.getTime() !== target.at.getTime()) {
      await supersede(db, job.id, [{ status: 'applied', at: from }]);
    }
    return true;
  }
  await supersede(db, job.id, [
    { status: 'applied', at: target.at },
    ...(from ? [{ status: 'applied' as const, at: from }] : []),
  ]);
  const moved = await db.update(statusEvents).set({ at })
    .where(and(eq(statusEvents.id, target.id), eq(statusEvents.at, target.at)))
    .returning({ id: statusEvents.id });
  return moved.length > 0;
}

/**
 * Puts an application an older add dated with its own run back on the job's own date. The owner
 * asks for this for one job; only that applied event moves, and the job is touched so the extension
 * pulls the corrected history too. A second application's events are left alone.
 */
export async function correctImportedAppliedDate(db: Db, id: string): Promise<boolean> {
  return writeJobs(db, async (tx) => {
    const [job] = await tx.select({ appliedAt: jobs.appliedAt, createdAt: jobs.createdAt }).from(jobs)
      .where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
    if (!job?.appliedAt) return false;
    const events = await tx.select({ id: statusEvents.id, status: statusEvents.status, at: statusEvents.at })
      .from(statusEvents).where(eq(statusEvents.jobId, id));
    const stale = importedAppliedEvent(job, events);
    if (!stale) return false;
    await supersede(tx, id, [{ status: 'applied', at: stale.at }]);
    await tx.update(statusEvents).set({ at: job.appliedAt }).where(eq(statusEvents.id, stale.id));
    await tx.update(jobs)
      .set({ updatedAt: sql`greatest(clock_timestamp(), ${jobs.updatedAt} + interval '1 millisecond')` })
      .where(eq(jobs.id, id));
    return true;
  });
}

/**
 * The applied status an older add stamped with the day it ran instead of the day the application
 * was sent. It created a job and its first status in one step, so that status carries the job's
 * creation time while the job's own date came from the first email. Exactly one applied event at
 * that moment is the leftover; a second application keeps its own date.
 */
export function importedAppliedEvent(
  job: { appliedAt: Date | null; createdAt: Date },
  events: AppliedEvent[],
): AppliedEvent | undefined {
  const sent = job.appliedAt;
  if (!sent) return undefined;
  const created = events.filter((event) => event.status === 'applied'
    && sameMoment(event.at, job.createdAt) && event.at > sent);
  return created.length === 1 ? created[0] : undefined;
}

export async function updateJob(db: Db, id: string, input: JobInput): Promise<void> {
  await writeJobs(db, async (tx) => {
    const [job] = await tx.select({ id: jobs.id, appliedAt: jobs.appliedAt, createdAt: jobs.createdAt }).from(jobs)
      .where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
    // The form always sends a day, turned into its moment at the input boundary. Saving notes on
    // the same day must not rewrite the moment the application actually went out; only a changed
    // day moves the date sent and its history.
    const next = input.appliedAt;
    const sameDay = !!job?.appliedAt && !!next && dayOf(job.appliedAt) === dayOf(next);
    const appliedAt = !next ? null : sameDay ? job!.appliedAt : next;
    await tx.update(jobs)
      .set({
        ...input,
        appliedAt,
        urlKey: input.url ? urlKey(input.url) : '',
        updatedAt: sql`greatest(clock_timestamp(), ${jobs.updatedAt} + interval '1 millisecond')`,
      })
      .where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
    // The date the owner types is the application date, so the history follows it too.
    if (job?.appliedAt && next && !sameDay) {
      await retimeAppliedEvent(tx, job, job.appliedAt, appliedAt!);
    }
  });
}

/**
 * Moves one interview, offer or rejection to the day the owner says it happened. The event keeps
 * its identity and status, and an edit drawn from a date that has since changed is refused rather
 * than overwriting the newer one. A date before the application, after today, or outside the
 * neighbouring events is refused, and the old moment is forgotten so a stale sync push cannot put
 * it back. The job is touched so the extension pulls the history too.
 */
export async function retimeResponseEvent(
  db: Db,
  jobId: string,
  eventId: string,
  from: Date,
  to: Date,
  now = new Date(),
): Promise<boolean> {
  return writeJobs(db, async (tx) => {
    const [job] = await tx.select({ id: jobs.id, appliedAt: jobs.appliedAt }).from(jobs)
      .where(and(eq(jobs.id, jobId), isNull(jobs.deletedAt)));
    if (!job) return false;
    const day = dayOf(to);
    if (dayOf(dayMoment(day, now)) !== day) return false;
    if (day > dayOf(now)) return false;
    if (job.appliedAt && day < dayOf(job.appliedAt)) return false;
    const events = await tx
      .select({ id: statusEvents.id, status: statusEvents.status, at: statusEvents.at })
      .from(statusEvents)
      .where(eq(statusEvents.jobId, jobId))
      .orderBy(asc(statusEvents.at), asc(statusEvents.id));
    const target = events.find((event) => event.id === eventId
      && RESPONSE_STATUSES.includes(event.status)
      && event.at.getTime() === from.getTime());
    if (!target) return false;
    const at = placeResponse(events, eventId, day, now);
    if (!at) return false;
    if (at.getTime() === target.at.getTime()) return true;
    await supersede(tx, jobId, [{ status: target.status, at: target.at }]);
    const moved = await tx.update(statusEvents)
      .set({ at })
      .where(and(
        eq(statusEvents.id, eventId),
        eq(statusEvents.jobId, jobId),
        eq(statusEvents.at, from),
        inArray(statusEvents.status, RESPONSE_STATUSES),
      ))
      .returning({ id: statusEvents.id });
    if (!moved.length) return false;
    await tx.update(jobs)
      .set({ updatedAt: sql`greatest(clock_timestamp(), ${jobs.updatedAt} + interval '1 millisecond')` })
      .where(eq(jobs.id, jobId));
    return true;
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

export interface StatusUndo {
  eventId: string;
  /** The status to put back, and the one being taken back. */
  from: Status;
  to: Status;
}

/**
 * The one change Undo can take back: the newest status event, when it is the job's current status
 * and a different status came before it. A later change becomes the newest event, so undo offers
 * only that one; two applications at the same company (two applied events) have nothing to swap.
 */
export function latestStatusChange(
  job: { status: Status },
  events: { id: string; status: Status; at: Date }[],
  undoneAt?: Date | null,
): StatusUndo | undefined {
  const ordered = [...events].sort(byTime);
  const latest = ordered.at(-1);
  if (!latest || latest.status !== job.status) return undefined;
  // One undo per change: once an event has been taken back, nothing older is offered.
  if (undoneAt && undoneAt.getTime() >= latest.at.getTime()) return undefined;
  const previous = ordered.at(-2);
  if (!previous || previous.status === latest.status) return undefined;
  return { eventId: latest.id, from: previous.status, to: latest.status };
}

/**
 * Takes back the job's latest status change: the job goes back to the status before it and that
 * timeline entry disappears. Refused when the status has moved on since, so it can only ever
 * reverse the newest change. The old moment is remembered so a device that still carries it cannot
 * bring it back, and the extension sees the reverted status and history on its next pull.
 */
export async function undoStatusChange(db: Db, id: string, expected: Status): Promise<Status | null> {
  return writeJobs(db, async (tx) => {
    const [job] = await tx.select({
      id: jobs.id, status: jobs.status, appliedAt: jobs.appliedAt, updatedAt: jobs.updatedAt,
    }).from(jobs).where(and(eq(jobs.id, id), isNull(jobs.deletedAt)));
    if (!job) return null;
    const events = await tx.select({ id: statusEvents.id, status: statusEvents.status, at: statusEvents.at })
      .from(statusEvents).where(eq(statusEvents.jobId, id)).orderBy(asc(statusEvents.at), asc(statusEvents.id));
    const blocked = await supersededEvents(tx, id);
    const undo = latestStatusChange(job, events, blocked.undoneAt);
    if (!undo || undo.to !== expected) return null;
    const latest = events.at(-1)!;
    const remaining = events.slice(0, -1);
    await supersede(tx, id, [{ status: undo.to, at: latest.at }], 'undone');
    await tx.delete(statusEvents).where(and(eq(statusEvents.id, undo.eventId), eq(statusEvents.jobId, id)));
    const updatedAt = new Date(Math.max(Date.now(), job.updatedAt.getTime() + 1));
    // A job in a sent status always keeps a date sent: the job's own, the newest applied event's,
    // or the newest event left.
    const appliedAt = isSent(undo.from)
      ? (job.appliedAt
        ?? [...remaining].reverse().find((event) => event.status === 'applied')?.at
        ?? remaining.at(-1)?.at
        ?? updatedAt)
      : null;
    await tx.update(jobs)
      .set({ status: undo.from, appliedAt, updatedAt })
      .where(eq(jobs.id, id));
    await notify(tx, CHANNEL.changed);
    return undo.from;
  });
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

/** A job with a name or link is content; a sync tombstone for an unknown id is only a marker. */
const hasContent = or(ne(jobs.company, ''), ne(jobs.title, ''), ne(jobs.url, ''));

/**
 * What Trash shows: the jobs the owner deleted, newest first, with the day each one left the board.
 * The board, Today and Analytics never read this list, and a blank sync tombstone is not a job.
 */
export function listTrash(db: Db) {
  return db.select({
    id: jobs.id, company: jobs.company, title: jobs.title, status: jobs.status,
    deletedAt: jobs.deletedAt, appliedAt: jobs.appliedAt,
  }).from(jobs).where(and(isNotNull(jobs.deletedAt), hasContent)).orderBy(desc(jobs.deletedAt), jobs.id);
}

export function trashCount(db: Db): Promise<number> {
  return db.$count(jobs, and(isNotNull(jobs.deletedAt), hasContent));
}

/**
 * Empties one trashed job without losing its tombstone: the row keeps its id, aliases and deleted
 * day, but its content, history, schedule, posting details and email links go. A device still
 * holding the job, a re-push, an alias or a backup import then lands on the marker and changes
 * nothing, instead of bringing the job back.
 */
async function blankTrashed(tx: Db, job: typeof jobs.$inferSelect): Promise<boolean> {
  if (!job.company && !job.title && !job.url) return false;
  await tx.delete(statusEvents).where(eq(statusEvents.jobId, job.id));
  await tx.delete(supersededStatusEvents).where(eq(supersededStatusEvents.jobId, job.id));
  await tx.delete(jobActivities).where(eq(jobActivities.jobId, job.id));
  await tx.delete(jobReferences).where(eq(jobReferences.jobId, job.id));
  await tx.update(emails).set({ jobId: null }).where(eq(emails.jobId, job.id));
  const updatedAt = new Date(Math.max(Date.now(), job.updatedAt.getTime() + 1));
  await tx.update(jobs).set({
    company: '', title: '', location: '', url: '', urlKey: '', source: '', notes: '',
    status: 'saved', appliedAt: null, updatedAt,
  }).where(eq(jobs.id, job.id));
  return true;
}

/** Deletes one trashed job for good, leaving the blank marker the sync protocol already uses. */
export async function purgeJob(db: Db, id: string): Promise<boolean> {
  return writeJobs(db, async (tx) => {
    const [job] = await tx.select().from(jobs)
      .where(and(eq(jobs.id, id), isNotNull(jobs.deletedAt)));
    if (!job || !(await blankTrashed(tx, job))) return false;
    await notify(tx, CHANNEL.changed);
    return true;
  });
}

/** Empties Trash: every job with content is blanked to a tombstone. Returns how many went. */
export async function emptyTrash(db: Db): Promise<number> {
  return writeJobs(db, async (tx) => {
    const rows = await tx.select().from(jobs).where(and(isNotNull(jobs.deletedAt), hasContent));
    let purged = 0;
    for (const job of rows) if (await blankTrashed(tx, job)) purged++;
    if (purged) await notify(tx, CHANNEL.changed);
    return purged;
  });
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
