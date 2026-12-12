import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import type { SyncChange, SyncMutation } from '@shared/sync-protocol';
import type { Application } from '@shared/types';
import { urlKey } from '@shared/job';
import type { Db } from './db';
import { dayOf } from './dates';
import { appSettings, jobAliases, jobs, statusEvents } from './db/schema';
import type { Job } from './db/schema';
import { changeStatus, findDuplicate, jobInput, markDeleted, resolveJobId, supersede, supersededEvents, writeJobs } from './jobs';
import type { BlockedEvents } from './jobs';

type Event = Pick<typeof statusEvents.$inferSelect, 'status' | 'at'>;
type KnownEvent = Event & { id: string };

function toChange(job: Job, events: Event[]): SyncChange {
  if (job.deletedAt) return { kind: 'delete', id: job.id };
  const { appliedAt, createdAt, updatedAt, deletedAt, revision, ...fields } = job;
  return {
    kind: 'upsert',
    job: {
      ...fields,
      appliedAt: appliedAt?.getTime(),
      createdAt: createdAt.getTime(),
      updatedAt: updatedAt.getTime(),
      history: events.map(({ status, at }) => ({ status, at: at.getTime() })),
    },
  };
}

function history(db: Db, ids: string[]) {
  return db.select().from(statusEvents)
    .where(inArray(statusEvents.jobId, ids))
    .orderBy(asc(statusEvents.at), asc(statusEvents.id));
}

export function pullChanges(db: Db, cursor: number) {
  const size = 100;
  return db.transaction(async (tx) => {
    const [settings] = await tx.select({ epoch: appSettings.syncEpoch }).from(appSettings).where(eq(appSettings.id, 'app'));
    if (!settings) throw new Error('Sync settings are missing. Run the database migrations.');
    const rows = await tx.select().from(jobs).where(gt(jobs.revision, cursor)).orderBy(asc(jobs.revision)).limit(size + 1);
    const page = rows.slice(0, size);
    const events = await history(tx, page.filter((job) => !job.deletedAt).map((job) => job.id));
    const byJob = Map.groupBy(events, (event) => event.jobId);
    return {
      epoch: settings.epoch,
      changes: page.map((job) => toChange(job, byJob.get(job.id) ?? [])),
      cursor: page.at(-1)?.revision ?? cursor,
      more: rows.length > size,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

/**
 * Adds the events the server does not know yet. A (status, at) the server moved away from is
 * dropped even when a device that has not pulled the correction still sends it, so a correction
 * never reappears as a second event.
 */
async function mergeHistory(
  db: Db,
  id: string,
  known: Event[],
  incoming: Application['history'],
  blocked?: BlockedEvents,
): Promise<boolean> {
  const moved = blocked ?? (await supersededEvents(db, id));
  const seen = new Set(known.map(({ status, at }) => `${status}:${at.getTime()}`));
  const added: Event[] = [];
  for (const { status, at } of incoming) {
    const key = `${status}:${at}`;
    if (seen.has(key) || moved.keys.has(key)) continue;
    seen.add(key);
    added.push({ status, at: new Date(at) });
  }
  if (added.length) {
    await db.insert(statusEvents).values(added.map((event) => ({ id: crypto.randomUUID(), jobId: id, ...event })));
  }
  return added.length > 0;
}

/**
 * Takes back the one event an undo push names, and only when that event is still the newest one on
 * the server and the push is going back to the status before it. Anything else ignores the marker
 * and lets the ordinary last-write-wins merge run, so an older or racing edit cannot delete a
 * change it never saw. The event's moment is remembered so a stale push cannot add it back.
 */
async function takeBackUndone(
  db: Db,
  id: string,
  incoming: Application,
  previous: Job,
  known: KnownEvent[],
  blocked: BlockedEvents,
): Promise<boolean> {
  const marker = incoming.undid;
  if (!marker || previous.deletedAt) return false;
  const target = known.find((event) => event.status === marker.status && event.at.getTime() === marker.at);
  const newest = known.at(-1);
  const before = known.at(-2);
  if (!target || newest?.id !== target.id || before?.status !== incoming.status) return false;
  // An undo newer than this event already spent the latest change; a second undo changes nothing.
  if (blocked.undoneAt && blocked.undoneAt.getTime() >= target.at.getTime()) return false;
  await db.delete(statusEvents).where(and(eq(statusEvents.id, target.id), eq(statusEvents.jobId, id)));
  await supersede(db, id, [{ status: target.status, at: target.at }], 'undone');
  blocked.keys.add(`${target.status}:${target.at.getTime()}`);
  return true;
}

async function upsert(db: Db, id: string, previous: Job | undefined, incoming: Application) {
  const url = jobInput.shape.url.safeParse(incoming.url);
  const fields = {
    company: incoming.company,
    title: incoming.title,
    location: incoming.location,
    url: url.success ? url.data : '',
    urlKey: url.success && url.data ? urlKey(url.data) : '',
    source: incoming.source,
    status: incoming.status,
    notes: incoming.notes,
    appliedAt: incoming.appliedAt === undefined ? null : new Date(incoming.appliedAt),
    updatedAt: new Date(incoming.updatedAt),
    deletedAt: null,
  };
  if (!previous) {
    previous = await findDuplicate(db, fields.urlKey, fields.company, fields.title);
    if (previous) {
      await db.insert(jobAliases).values({ id, jobId: previous.id });
      id = previous.id;
    }
  }

  // A tombstone always belongs to a job that exists, so a new job needs no lookup.
  const blocked: BlockedEvents = previous
    ? await supersededEvents(db, id)
    : { keys: new Set(), appliedAt: new Set(), appliedDays: new Set(), undoneAt: null };
  // The owner corrected the date sent on the server. A device edit that carries the old day is
  // not newer for that field: keep the correction while taking the rest of the edit.
  if (previous && fields.appliedAt
    && (blocked.appliedAt.has(fields.appliedAt.getTime()) || blocked.appliedDays.has(dayOf(fields.appliedAt)))) {
    fields.appliedAt = previous.appliedAt;
  }
  const wins = !previous || incoming.updatedAt > previous.updatedAt.getTime();
  const timeline = previous ? await history(db, [id]) : [];
  // Only a winning push may take an event back: the status it carries is the one being applied.
  if (previous && wins) await takeBackUndone(db, id, incoming, previous, timeline, blocked);
  const createdAt = new Date(Math.min(incoming.createdAt, previous?.createdAt.getTime() ?? incoming.createdAt));
  if (!previous) {
    [previous] = await db.insert(jobs).values({ id, ...fields, createdAt }).returning();
  } else if (wins) {
    [previous] = await db.update(jobs).set({ ...fields, createdAt }).where(eq(jobs.id, id)).returning();
  }
  const events = [...incoming.history];
  if (!events.some((event) => event.status === incoming.status)) {
    // A change without history still knows when it was applied; the last edit is not that day.
    const at = incoming.status === 'applied' ? (fields.appliedAt ?? new Date(incoming.updatedAt)) : new Date(incoming.updatedAt);
    events.push({ status: incoming.status, at: at.getTime() });
  }
  if (await mergeHistory(db, id, timeline, events, blocked) && !wins) {
    await db.update(jobs).set({ updatedAt: previous.updatedAt }).where(eq(jobs.id, id));
  }
  return previous;
}

export function mutateJob(db: Db, mutation: SyncMutation): Promise<SyncChange | undefined> {
  return writeJobs(db, async (tx) => {
    const id = await resolveJobId(tx, mutation.kind === 'upsert' ? mutation.job.id : mutation.id);
    let [job] = await tx.select().from(jobs).where(eq(jobs.id, id));

    if (mutation.kind === 'upsert') {
      job = await upsert(tx, id, job, mutation.job);
    } else {
      const newer = !job || mutation.updatedAt > job.updatedAt.getTime();
      const at = new Date(mutation.updatedAt);
      if (mutation.kind === 'delete' && newer) {
        if (job) {
          job = await markDeleted(tx, id, at);
        } else {
          [job] = await tx.insert(jobs).values({
            id, company: '', title: '', location: '', url: '', urlKey: '', source: '', notes: '',
            status: 'saved', createdAt: at, updatedAt: at, deletedAt: at,
          }).returning();
        }
      } else if (mutation.kind === 'status' && job && !job.deletedAt) {
        if (newer && job.status !== mutation.status) {
          job = await changeStatus(tx, job, mutation.status, at);
        } else if (newer) {
          [job] = await tx.update(jobs).set({ updatedAt: at }).where(eq(jobs.id, id)).returning();
        } else if (job.status !== mutation.status &&
          await mergeHistory(tx, id, await history(tx, [id]), [{ status: mutation.status, at: mutation.updatedAt }])) {
          await tx.update(jobs).set({ updatedAt: job.updatedAt }).where(eq(jobs.id, id));
        }
      }
    }

    return job && toChange(job, job.deletedAt ? [] : await history(tx, [job.id]));
  });
}
