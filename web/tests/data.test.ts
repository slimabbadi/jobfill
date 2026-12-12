import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testDatabase } from './fixtures/database';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@/lib/db/schema';
import { acceptReplies, addFoundGroups, deleteJobs, ignoreEmails, moveJobs, restoreIgnored, restoreIgnoredFound, restoreJobs, revertMoves, undoAcceptedReplies, undoAddedFound } from '@/lib/bulk';
import { acceptEmail, addFound, contradicts, discoverCached, fileEmail, foundApplications, foundEmailEvidence, ignoredApplications, pendingEmailCount, pendingEmails, rejudgePending, rematchCached } from '@/lib/emails';
import { guessCompany, guessRole } from '@/lib/guess';
import { saveAccount, seal, unseal } from '@/lib/gmail-account';
import type { GmailClient } from '@/lib/gmail-sync';
import { DOWNLOADS_PER_RUN, GmailProblem, HistoryGone, syncGmail } from '@/lib/gmail-sync';
import { gmailMessage, readGmail } from '@/lib/gmail';
import type { Judge, Verdict } from '@/lib/judge';
import { availableJudges, chooseJudge, chosenJudge } from '@/lib/judge';
import { findMeaning } from '@/lib/keywords';
import { dayMoment, dayOf } from '@/lib/dates';
import { addJob, backupJobs, correctImportedAppliedDate, deleteJob, emptyTrash, getJob, importJobs, importedAppliedEvent, jobCard, jobInput, latestStatusChange, listJobCards, listJobs, listTrash, purgeJob, retimeResponseEvent, setStatus, similarJobs, supersededEvents, trashCount, undoStatusChange, updateJob } from '@/lib/jobs';
import { activityInput, addActivity, checkKindTime, completeActivity, deleteActivity, dueActivities, listJobActivities, reopenActivity, updateActivity, type ActivityInput } from '@/lib/activities';
import { readJobReference, saveJobReference } from '@/lib/references';
import { parseJobReference } from '@/lib/job-reference';
import type { JobReference } from '@/lib/job-reference';
import { exportJobs, exportJson } from '@/lib/export';
import { mutateJob, pullChanges } from '@/lib/sync-jobs';
import type { Application } from '@shared/types';

const queries: string[] = [];
const db = testDatabase(queries);

const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };
const add = async (company: string, title = 'Developer', status: 'applied' | 'saved' = 'applied') =>
  (await addJob(db, { ...blank, company, title }, status)).id;
const rejection = {
  id: 'm1',
  from: 'HR <jobs@acme.de>',
  subject: 'Ihre Bewerbung',
  text: 'Wir haben uns für andere Kandidaten entschieden.',
  receivedAt: new Date('2026-12-01'),
};

describe('jobs', () => {
  it('loads one narrow job-list query with only linked reply metadata', async () => {
    const id = await add('Acme');
    const otherId = await add('Other');
    const receivedAt = new Date('2027-01-01T08:00:00Z');
    await db.insert(schema.emails).values([
      { id: 'pending', jobId: id, subject: 'Offer', state: 'pending', kind: 'offer', wordsKind: 'interview', receivedAt, from: '', excerpt: 'private excerpt', phrase: '' },
      { id: 'ignored', jobId: id, subject: 'Ignored', state: 'ignored', kind: 'received', receivedAt, from: '', excerpt: '', phrase: '' },
    ]);
    queries.length = 0;

    const cards = (await listJobCards(db)).map(jobCard);
    expect(cards.find((job) => job.id === id)).toMatchObject({
      text: ['Offer'], hasReplies: true, disputed: true, receivedAt: receivedAt.getTime(),
    });
    expect(cards.find((job) => job.id === otherId)).toMatchObject({ text: [], hasReplies: false, disputed: false });
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toMatch(/"(excerpt|revision|url_key)"/);
  });

  it('does not add the same posting twice', async () => {
    const first = await addJob(db, { ...blank, company: 'A', url: 'https://x.io/jobs/1' }, 'saved');
    const second = await addJob(db, { ...blank, company: 'B', url: 'https://www.x.io/jobs/1/apply' }, 'saved');
    expect(second).toEqual({ id: first.id, existed: true });
  });

  it('records the date sent once, and clears it when moved back', async () => {
    const id = await add('Acme', 'Dev', 'saved');
    await setStatus(db, id, 'applied', new Date('2026-12-01'));
    await setStatus(db, id, 'interviewing', new Date('2026-12-05'));
    expect((await getJob(db, id))!.job.appliedAt).toEqual(new Date('2026-12-01'));
    await setStatus(db, id, 'saved');
    expect((await getJob(db, id))!.job.appliedAt).toBeNull();
  });

  it('starts a new application on the day it was sent, in its history too', async () => {
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: new Date('2026-09-05') }, 'applied')).id;
    const { job, events } = (await getJob(db, id))!;
    expect(job.appliedAt).toEqual(new Date('2026-09-05'));
    expect(events).toEqual([expect.objectContaining({ status: 'applied', at: new Date('2026-09-05') })]);
  });

  it('moves the applied history when the owner corrects the date sent', async () => {
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: new Date('2026-12-11') }, 'applied')).id;
    await setStatus(db, id, 'rejected', new Date('2026-12-11'));

    await updateJob(db, id, { ...blank, company: 'Kake', appliedAt: new Date('2026-09-05') });

    const { job, events } = (await getJob(db, id))!;
    expect(job.appliedAt).toEqual(new Date('2026-09-05'));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'applied', at: new Date('2026-09-05') }),
      expect.objectContaining({ status: 'rejected', at: new Date('2026-12-11') }),
    ]));
  });

  it('puts an imported applied date back only when the owner asks, and keeps a later application', async () => {
    const imported = new Date('2026-12-11T09:00:00Z');
    const id = (await addJob(db, { ...blank, company: 'Kake', title: 'Developer', appliedAt: new Date('2026-09-05') }, 'applied')).id;
    // What the old found-application import left behind: the first status at the job's creation time.
    await db.update(schema.jobs).set({ createdAt: imported }).where(eq(schema.jobs.id, id));
    await db.update(schema.statusEvents).set({ at: imported }).where(eq(schema.statusEvents.jobId, id));
    await db.insert(schema.statusEvents).values({ id: 'second', jobId: id, status: 'applied', at: new Date('2026-12-20') });

    const before = (await getJob(db, id))!;
    expect(importedAppliedEvent(before.job, before.events)).toMatchObject({ status: 'applied', at: imported });
    // Reading the page changes nothing; the owner decides.
    expect(before.events).toHaveLength(2);

    expect(await correctImportedAppliedDate(db, id)).toBe(true);
    const after = (await getJob(db, id))!;
    expect(after.events).toHaveLength(2);
    expect(after.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'applied', at: new Date('2026-09-05') }),
      expect.objectContaining({ status: 'applied', at: new Date('2026-12-20') }),
    ]));
    expect(await correctImportedAppliedDate(db, id)).toBe(false);
  });

  it('moves only the leftover applied event when an older application is re-dated', async () => {
    const imported = new Date('2026-12-11T09:00:00Z');
    const id = (await addJob(db, { ...blank, company: 'Kake', title: 'Developer', appliedAt: new Date('2026-09-05') }, 'applied')).id;
    await db.update(schema.jobs).set({ createdAt: imported }).where(eq(schema.jobs.id, id));
    await db.update(schema.statusEvents).set({ at: imported }).where(eq(schema.statusEvents.jobId, id));
    await db.insert(schema.statusEvents).values({ id: 'second', jobId: id, status: 'applied', at: new Date('2026-12-20') });

    await updateJob(db, id, { ...blank, company: 'Kake', title: 'Developer', appliedAt: new Date('2026-10-01') });

    const { events } = (await getJob(db, id))!;
    expect(events).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'applied', at: new Date('2026-10-01') }),
      expect.objectContaining({ id: 'second', status: 'applied', at: new Date('2026-12-20') }),
    ]));
  });

  it('leaves applied history alone when no event is the one the old date names', async () => {
    const id = (await addJob(db, { ...blank, company: 'Kake', title: 'Developer', appliedAt: new Date('2026-09-10') }, 'applied')).id;
    await db.insert(schema.statusEvents).values({ id: 'second', jobId: id, status: 'applied', at: new Date('2026-12-20') });
    await db.update(schema.jobs).set({ appliedAt: new Date('2026-08-01') }).where(eq(schema.jobs.id, id));

    await updateJob(db, id, { ...blank, company: 'Kake', title: 'Developer', appliedAt: new Date('2026-10-01') });

    const { job, events } = (await getJob(db, id))!;
    expect(job.appliedAt).toEqual(new Date('2026-10-01'));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'applied', at: new Date('2026-09-10') }),
      expect.objectContaining({ id: 'second', status: 'applied', at: new Date('2026-12-20') }),
    ]));
  });

  it('moves one response event to the day the owner gives, and refuses a stale edit', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const id = (await addJob(db, {
      ...blank, company: 'Kake', appliedAt: new Date('2026-12-01T09:00:00Z'),
    }, 'applied', now)).id;
    await setStatus(db, id, 'rejected', new Date('2026-12-11T09:00:00Z'));
    const rejected = (await getJob(db, id))!.events.find((event) => event.status === 'rejected')!;
    const corrected = dayMoment('2026-12-09', now);
    const [before] = await db.select({ revision: schema.jobs.revision }).from(schema.jobs).where(eq(schema.jobs.id, id));

    expect(await retimeResponseEvent(db, id, rejected.id, rejected.at, corrected, now)).toBe(true);
    const after = (await getJob(db, id))!;
    expect(after.job.status).toBe('rejected');
    expect(after.events).toContainEqual(expect.objectContaining({ id: rejected.id, status: 'rejected', at: corrected }));
    // The revision moves so the extension pulls the corrected history on its next sync.
    const [moved] = await db.select({ revision: schema.jobs.revision }).from(schema.jobs).where(eq(schema.jobs.id, id));
    expect(moved.revision).toBeGreaterThan(before.revision);

    // A second edit drawn from the old date cannot overwrite the new one.
    expect(await retimeResponseEvent(db, id, rejected.id, rejected.at, dayMoment('2026-12-08', now), now)).toBe(false);
    expect((await getJob(db, id))!.events).toContainEqual(expect.objectContaining({ id: rejected.id, at: corrected }));
  });

  it('refuses a reply dated before the application, after today, or out of order', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const id = (await addJob(db, {
      ...blank, company: 'Kake', appliedAt: new Date('2026-12-05T09:00:00Z'),
    }, 'applied', now)).id;
    await setStatus(db, id, 'interviewing', new Date('2026-12-08T09:00:00Z'));
    await setStatus(db, id, 'rejected', new Date('2026-12-10T09:00:00Z'));
    const rejected = (await getJob(db, id))!.events.find((event) => event.status === 'rejected')!;

    // Tomorrow, before the application, and before the interview all leave the history alone.
    expect(await retimeResponseEvent(db, id, rejected.id, rejected.at, dayMoment('2026-12-13', now), now)).toBe(false);
    expect(await retimeResponseEvent(db, id, rejected.id, rejected.at, dayMoment('2026-12-04', now), now)).toBe(false);
    expect(await retimeResponseEvent(db, id, rejected.id, rejected.at, dayMoment('2026-12-07', now), now)).toBe(false);

    // The interview's own day is reachable, and the reply stays after the interview on that day.
    expect(await retimeResponseEvent(db, id, rejected.id, rejected.at, dayMoment('2026-12-08', now), now)).toBe(true);
    const events = (await getJob(db, id))!.events;
    const moved = events.find((event) => event.id === rejected.id)!;
    const interview = events.find((event) => event.status === 'interviewing')!;
    expect(dayOf(moved.at)).toBe('2026-12-08');
    expect(moved.at.getTime()).toBeGreaterThan(interview.at.getTime());
  });

  it('keeps the exact date sent and its history time when notes save on the same day', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const sentAt = new Date('2026-12-11T09:15:00Z');
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: sentAt }, 'applied', now)).id;

    // The web form sends the calendar day only.
    await updateJob(db, id, { ...blank, company: 'Kake', notes: 'First note', appliedAt: dayMoment('2026-12-11', now) });
    let { job, events } = (await getJob(db, id))!;
    expect(job.appliedAt).toEqual(sentAt);
    expect(events.find((event) => event.status === 'applied')!.at).toEqual(sentAt);

    // MCP sends the same day through `dayMoment` as its input boundary.
    await updateJob(db, id, { ...blank, company: 'Kake', notes: 'Second note', appliedAt: dayMoment('2026-12-11', now) });
    ({ job, events } = (await getJob(db, id))!);
    expect(job.appliedAt).toEqual(sentAt);
    expect(events.find((event) => event.status === 'applied')!.at).toEqual(sentAt);
  });

  it('stores a date-only application added this morning inside today, not later', async () => {
    const now = new Date('2026-12-12T05:00:00Z');
    // What the form and MCP send for today before noon: today's moment, which is now, not noon.
    const id = (await addJob(db, {
      ...blank, company: 'Morning', appliedAt: dayMoment('2026-12-12', now),
    }, 'applied', now)).id;
    const { job, events } = (await getJob(db, id))!;
    expect(dayOf(job.appliedAt!)).toBe('2026-12-12');
    expect(job.appliedAt!.getTime()).toBeLessThanOrEqual(now.getTime());
    expect(events[0].at.getTime()).toBe(job.appliedAt!.getTime());
  });

  it('keeps the application before a reply when both fall on the day the owner picks', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const id = (await addJob(db, {
      ...blank, company: 'Kake', appliedAt: new Date('2026-12-01T09:00:00Z'),
    }, 'applied', now)).id;
    await setStatus(db, id, 'rejected', new Date('2026-12-10T09:00:00Z'));

    // Noon in the owner's zone would sort after a 09:00 reply; the stored moment must not.
    await updateJob(db, id, { ...blank, company: 'Kake', appliedAt: dayMoment('2026-12-10', now) });

    const { events } = (await getJob(db, id))!;
    const applied = events.find((event) => event.status === 'applied')!;
    const rejected = events.find((event) => event.status === 'rejected')!;
    expect(dayOf(applied.at)).toBe('2026-12-10');
    expect(applied.at.getTime()).toBeLessThan(rejected.at.getTime());
  });

  it('looks up forgotten timestamps for one job with a single narrow query', async () => {
    const id = await add('Quiet Co');
    queries.length = 0;

    expect((await supersededEvents(db, id)).keys.size).toBe(0);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/^select "status", "at", "reason" from "superseded_status_events" where "superseded_status_events"\."job_id" = \$1$/);
  });

  it('migrates the per-job superseded timestamp key', async () => {
    const indexes = await db.select({ definition: sql<string>`indexdef` })
      .from(sql`pg_indexes`)
      .where(sql`tablename = 'superseded_status_events'`);

    expect(indexes.map(({ definition }) => definition)).toEqual([
      expect.stringMatching(/UNIQUE INDEX superseded_status_events_job_id_status_at_pk .*\(job_id, status, at\)$/),
    ]);
  });

  it('leaves a correction and its memory untouched when the move fails', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const id = (await addJob(db, {
      ...blank, company: 'Kake', appliedAt: new Date('2026-12-01T09:00:00Z'),
    }, 'applied', now)).id;
    await setStatus(db, id, 'rejected', new Date('2026-12-11T09:00:00Z'));
    const rejected = (await getJob(db, id))!.events.find((event) => event.status === 'rejected')!;
    await db.execute(sql`alter table status_events add constraint rejected_day check (at not between '2026-12-06' and '2026-12-07')`);

    await expect(retimeResponseEvent(db, id, rejected.id, rejected.at, dayMoment('2026-12-06', now), now)).rejects.toThrow();
    const { events } = (await getJob(db, id))!;
    expect(events.find((event) => event.id === rejected.id)).toMatchObject({ at: rejected.at });
    expect(await db.select().from(schema.supersededStatusEvents)).toEqual([]);
  });

  it('refuses links that are not web pages', () => {
    expect(jobInput.safeParse({ ...blank, url: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('imports a backup once, and does not revive deleted jobs', async () => {
    const backup = backupJobs.parse([
      { id: 'b1', company: 'Acme', title: 'Dev', status: 'applied', appliedAt: 1, createdAt: 1, updatedAt: 1, history: [{ status: 'applied', at: 1 }] },
    ]);
    expect(await importJobs(db, backup)).toEqual({ added: 1, skipped: 0, filled: 0 });
    await deleteJob(db, 'b1');
    expect(await importJobs(db, backup)).toEqual({ added: 0, skipped: 1, filled: 0 });
    expect(await listJobs(db)).toEqual([]);
  });

  it('exports live jobs with notes and history but no email, in a file the import takes back', async () => {
    const kept = (await addJob(db, { ...blank, company: 'Acme', title: 'Dev', url: 'https://acme.io/jobs/1', notes: 'Ask about visa' }, 'saved')).id;
    await setStatus(db, kept, 'applied', new Date('2030-01-02T09:00:00Z'));
    await deleteJob(db, await add('Gone'));
    await db.insert(schema.emails).values({
      id: 'mail', jobId: kept, subject: 'Private subject', excerpt: 'private excerpt', state: 'accepted', kind: 'received',
      receivedAt: new Date('2026-12-03'), from: 'hr@acme.io', phrase: '',
    });
    queries.length = 0;

    const exported = await exportJobs(db);
    expect(queries.filter((query) => /^select/i.test(query))).toHaveLength(4);
    expect(queries.join('\n')).not.toMatch(/"(emails|gmail_messages)"/);
    expect(exported).toEqual([expect.objectContaining({
      id: kept, company: 'Acme', notes: 'Ask about visa', status: 'applied', appliedAt: Date.parse('2030-01-02T09:00:00Z'),
      history: [expect.objectContaining({ status: 'saved' }), { status: 'applied', at: Date.parse('2030-01-02T09:00:00Z') }],
    })]);
    expect(JSON.stringify(exported)).not.toMatch(/Gone|Private subject|private excerpt|hr@acme/);

    const file = JSON.parse(exportJson(exported, new Date('2026-12-12T10:00:00Z')));
    expect(file).toMatchObject({ format: 'jobfill-jobs', version: 2, exportedAt: '2026-12-12T10:00:00.000Z' });
    await db.delete(schema.emails);
    await db.delete(schema.statusEvents);
    await db.delete(schema.jobs);
    expect(await importJobs(db, backupJobs.parse(file.applications))).toEqual({ added: 1, skipped: 0, filled: 0 });
    expect(await exportJobs(db)).toEqual(exported);
  });
});

describe('job sync', () => {
  const posting: Application = {
    id: 'device-job', company: 'Acme', title: 'Developer', location: '', url: 'https://example.com/jobs/1',
    urlKey: '', source: '', status: 'applied', notes: '', appliedAt: 20, createdAt: 10, updatedAt: 20,
    history: [{ status: 'saved', at: 10 }, { status: 'applied', at: 20 }],
  };
  const upsert = (job = posting) => mutateJob(db, { kind: 'upsert', job });

  it('replays an upsert without repeating events or advancing the cursor', async () => {
    expect(await upsert()).toMatchObject({ kind: 'upsert', job: { id: posting.id } });
    const first = await pullChanges(db, 0);
    expect(first.changes).toMatchObject([{ kind: 'upsert', job: { history: posting.history } }]);
    await upsert();
    expect(await pullChanges(db, first.cursor)).toEqual({
      changes: [], cursor: first.cursor, more: false, epoch: first.epoch,
    });
  });

  it('dates an applied status sent without its history on the day it was applied', async () => {
    const appliedAt = Date.parse('2026-09-05T09:00:00Z');
    await upsert({ ...posting, id: 'no-history', appliedAt, updatedAt: Date.parse('2026-12-11T09:00:00Z'), history: [] });
    const { events } = (await getJob(db, 'no-history'))!;
    expect(events).toEqual([expect.objectContaining({ status: 'applied', at: new Date(appliedAt) })]);
  });

  it('matches posting URLs and normalized company and role, including jobs imported before sync', async () => {
    const old = backupJobs.parse([{ ...posting, id: 'backup-job', urlKey: 'old-format' }]);
    await importJobs(db, old);
    expect(await upsert({ ...posting, url: 'https://www.example.com/jobs/1/apply', company: 'Other' }))
      .toMatchObject({ kind: 'upsert', job: { id: 'backup-job' } });
    expect(await upsert({ ...posting, id: 'second-browser', url: '', company: 'acME' }))
      .toMatchObject({ kind: 'upsert', job: { id: 'backup-job' } });
    expect(await listJobs(db)).toHaveLength(1);
    // The alias still works after the response that assigned it was lost and the posting changes.
    await mutateJob(db, { kind: 'status', id: 'second-browser', status: 'interviewing', updatedAt: 30 });
    expect(await mutateJob(db, { kind: 'delete', id: posting.id, updatedAt: 40 }))
      .toEqual({ kind: 'delete', id: 'backup-job' });
    expect(await listJobs(db)).toEqual([]);
  });

  it('pulls confirmed Gmail statuses and deletions after the last cursor', async () => {
    await upsert();
    const initial = await pullChanges(db, 0);
    await fileEmail(db, rejection);
    await acceptEmail(db, rejection.id, posting.id, 'rejected');
    const changed = await pullChanges(db, initial.cursor);
    expect(changed.cursor).toBeGreaterThan(initial.cursor);
    expect(changed.changes).toMatchObject([{ kind: 'upsert', job: { status: 'rejected' } }]);
    await deleteJob(db, posting.id);
    expect((await pullChanges(db, changed.cursor)).changes).toEqual([{ kind: 'delete', id: posting.id }]);
  });

  it('keeps the newest edit and all distinct status events when older edits arrive late', async () => {
    await upsert();
    await mutateJob(db, { kind: 'status', id: posting.id, status: 'offer', updatedAt: 50 });
    await upsert({ ...posting, updatedAt: 30, status: 'interviewing', history: [{ status: 'interviewing', at: 30 }] });
    const current = await mutateJob(db, { kind: 'delete', id: posting.id, updatedAt: 40 });
    expect(current).toMatchObject({ kind: 'upsert', job: {
      status: 'offer',
      history: [...posting.history, { status: 'interviewing', at: 30 }, { status: 'offer', at: 50 }],
    } });
    await mutateJob(db, { kind: 'delete', id: posting.id, updatedAt: 60 });
    expect(await upsert()).toEqual({ kind: 'delete', id: posting.id });
  });

  it('lets a newer web edit survive replay from a browser whose clock is ahead', async () => {
    const ahead = { ...posting, updatedAt: Date.now() + 60_000 };
    await upsert(ahead);
    await setStatus(db, posting.id, 'offer');
    expect(await upsert(ahead)).toMatchObject({ kind: 'upsert', job: { status: 'offer' } });
    await deleteJob(db, posting.id);
    expect(await upsert(ahead)).toEqual({ kind: 'delete', id: posting.id });
  });

  it('keeps a corrected reply when a device pushes the old timestamp again', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const applied = Date.parse('2026-12-01T09:00:00Z');
    const stale = Date.parse('2026-12-11T09:00:00Z');
    const corrected = dayMoment('2026-12-09', now);
    const retimed: Application = {
      ...posting, id: 'retimed', status: 'rejected', appliedAt: applied,
      createdAt: applied, updatedAt: Date.parse('2026-12-11T10:00:00Z'),
      history: [{ status: 'applied', at: applied }, { status: 'rejected', at: stale }],
    };
    await upsert(retimed);
    const rejected = (await getJob(db, 'retimed'))!.events.find((event) => event.status === 'rejected')!;
    expect(await retimeResponseEvent(db, 'retimed', rejected.id, rejected.at, corrected, now)).toBe(true);

    // The device has not pulled the correction, its edit is newer, and it brings a real new event.
    const offer = Date.parse('2026-12-12T09:00:00Z');
    await upsert({
      ...retimed, status: 'offer', notes: 'Later note', updatedAt: Date.now() + 60_000,
      history: [...retimed.history, { status: 'offer', at: offer }],
    });
    const after = (await getJob(db, 'retimed'))!;
    expect(after.job.notes).toBe('Later note');
    expect(after.job.status).toBe('offer');
    expect(after.events.filter((event) => event.status === 'rejected')).toEqual([
      expect.objectContaining({ at: corrected }),
    ]);
    expect(after.events).toContainEqual(expect.objectContaining({ status: 'offer', at: new Date(offer) }));
    expect(after.events).toHaveLength(3);
  });

  it('keeps a corrected date sent when a later device edit still carries the old one', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const staleApplied = Date.parse('2026-12-11T09:00:00Z');
    const corrected = dayMoment('2026-09-05', now);
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: new Date(staleApplied) }, 'applied', now)).id;
    await updateJob(db, id, { ...blank, company: 'Kake', appliedAt: corrected });

    await upsert({
      ...posting, id, company: 'Kake', status: 'applied', notes: 'Later note', appliedAt: staleApplied,
      createdAt: staleApplied, updatedAt: Date.now() + 60_000,
      history: [{ status: 'applied', at: staleApplied }],
    });
    const { job, events } = (await getJob(db, id))!;
    expect(job.notes).toBe('Later note');
    expect(job.appliedAt).toEqual(corrected);
    expect(events.filter((event) => event.status === 'applied')).toHaveLength(1);
    expect(events.find((event) => event.status === 'applied')!.at).toEqual(corrected);
  });

  it('keeps a corrected date sent when a device names the same old day at another time', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const stored = Date.parse('2026-12-11T09:00:00Z');
    const device = Date.parse('2026-12-11T12:00:00Z');
    const corrected = dayMoment('2026-09-05', now);
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: new Date(stored) }, 'applied', now)).id;
    await updateJob(db, id, { ...blank, company: 'Kake', appliedAt: corrected });

    // A device that has not pulled stores the same day as noon UTC instead.
    await upsert({
      ...posting, id, company: 'Kake', status: 'applied', appliedAt: device,
      createdAt: stored, updatedAt: Date.now() + 60_000, history: [],
    });
    const { job, events } = (await getJob(db, id))!;
    expect(job.appliedAt).toEqual(corrected);
    expect(events).toEqual([expect.objectContaining({ status: 'applied', at: corrected })]);
  });

  it('forgets every reply timestamp it moved away from across repeated corrections', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const applied = Date.parse('2026-12-01T09:00:00Z');
    const stale = Date.parse('2026-12-11T09:00:00Z');
    const first = dayMoment('2026-12-10', now);
    const second = dayMoment('2026-12-09', now);
    const retimed: Application = {
      ...posting, id: 'twice', status: 'rejected', appliedAt: applied,
      createdAt: applied, updatedAt: Date.parse('2026-12-11T10:00:00Z'),
      history: [{ status: 'applied', at: applied }, { status: 'rejected', at: stale }],
    };
    await upsert(retimed);
    const rejected = (await getJob(db, 'twice'))!.events.find((event) => event.status === 'rejected')!;
    expect(await retimeResponseEvent(db, 'twice', rejected.id, rejected.at, first, now)).toBe(true);
    expect(await retimeResponseEvent(db, 'twice', rejected.id, first, second, now)).toBe(true);

    // A device that pulled neither correction still sends the original history.
    await upsert({ ...retimed, updatedAt: Date.now() + 60_000 });
    const events = (await getJob(db, 'twice'))!.events;
    expect(events.filter((event) => event.status === 'rejected')).toEqual([
      expect.objectContaining({ at: second }),
    ]);
    expect(events).toHaveLength(2);
  });

  it('keeps a corrected imported application date when a stale push returns', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const imported = new Date('2026-12-11T09:00:00Z');
    const appliedDay = dayMoment('2026-09-05', now);
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: appliedDay }, 'applied', now)).id;
    await db.update(schema.jobs).set({ createdAt: imported }).where(eq(schema.jobs.id, id));
    await db.update(schema.statusEvents).set({ at: imported }).where(eq(schema.statusEvents.jobId, id));
    expect(await correctImportedAppliedDate(db, id)).toBe(true);

    // The device still has the day the job was added as its applied status.
    await upsert({
      ...posting, id, company: 'Kake', status: 'applied', appliedAt: appliedDay.getTime(),
      createdAt: imported.getTime(), updatedAt: Date.now() + 60_000,
      history: [{ status: 'applied', at: imported.getTime() }],
    });
    const { job, events } = (await getJob(db, id))!;
    expect(job.appliedAt).toEqual(appliedDay);
    expect(events).toEqual([expect.objectContaining({ status: 'applied', at: appliedDay })]);
  });
});

describe('incoming email', () => {
  it('counts replies without selecting their contents', async () => {
    const id = await add('Acme');
    await fileEmail(db, rejection);
    await fileEmail(db, { ...rejection, id: 'm2' });
    await acceptEmail(db, 'm2', id, null);
    queries.length = 0;

    expect(await pendingEmailCount(db)).toBe(1);
    expect(queries).toEqual([expect.stringMatching(/^select count\(\*\)/i)]);
  });

  it('waits for the user before changing a status', async () => {
    const id = await add('Acme GmbH');
    expect(await fileEmail(db, rejection)).toBe('needs_review');
    expect((await pendingEmails(db))[0]).toMatchObject({ kind: 'rejected', jobId: id, phrase: 'für andere * entschieden' });
    expect((await getJob(db, id))!.job.status).toBe('applied');
    await acceptEmail(db, 'm1', id, 'rejected');
    const after = (await getJob(db, id))!;
    expect(after.job.status).toBe('rejected');
    expect(after.emails).toHaveLength(1);
    expect(await pendingEmails(db)).toEqual([]);
  });

  it('dates a confirmed reply by when it arrived, not when it was confirmed', async () => {
    const id = await add('Acme GmbH');
    await fileEmail(db, rejection);
    await acceptEmail(db, rejection.id, id, 'rejected');
    expect((await getJob(db, id))!.events).toContainEqual(
      expect.objectContaining({ status: 'rejected', at: rejection.receivedAt }),
    );
  });

  it('is stored once even if delivered twice', async () => {
    await add('Acme');
    await fileEmail(db, rejection);
    expect(await fileEmail(db, rejection)).toBe('duplicate');
  });

  it('keeps nothing about companies not on the list', async () => {
    expect(await fileEmail(db, rejection)).toBe('no_match');
    expect(await db.select().from(schema.emails)).toEqual([]);
  });

  it('files a receipt quietly when the job is already marked as applied', async () => {
    await add('Acme');
    expect(await fileEmail(db, { ...rejection, text: 'Vielen Dank für Ihre Bewerbung.' })).toBe('linked');
  });

  it('shows an email with no known phrase only when the company sent it', async () => {
    await add('Acme');
    expect(await fileEmail(db, { ...rejection, id: 'a', text: 'Hallo' })).toBe('needs_review');
    expect(await fileEmail(db, { ...rejection, id: 'b', from: 'news@other.de', text: 'Acme is in the news' })).toBe('no_match');
  });

  it('uses the role to choose between two jobs at one company', async () => {
    await add('Acme', 'Data Analyst');
    const id = await add('Acme', 'Frontend Developer (m/w/d)');
    await fileEmail(db, { ...rejection, id: 'a', subject: 'Frontend Developer' });
    await fileEmail(db, { ...rejection, id: 'b' });
    const byId = new Map((await pendingEmails(db)).map((e) => [e.id, e.jobId]));
    expect(byId.get('a')).toBe(id);
    expect(byId.get('b')).toBeNull();
  });

  it('does not match part of a word, or a job title saved as the company', async () => {
    await add('Acm');
    await add('Senior Engineer', 'Senior Engineer – Backend');
    expect(await fileEmail(db, { ...rejection, subject: 'Senior Engineer' })).toBe('no_match');
  });
});

describe('judging emails with a model', () => {
  const asked: string[] = [];
  const model = (verdict: Partial<Verdict> | Error): Judge => async (email) => {
    asked.push(email.subject);
    if (verdict instanceof Error) throw verdict;
    return { kind: 'rejected', phrase: '', judgedBy: 'test-model', confidence: 0.9, reason: '', ...verdict };
  };
  beforeEach(() => {
    asked.length = 0;
  });

  it('files what the model decided, and how sure it was', async () => {
    await add('Acme');
    const plain = { ...rejection, text: 'Thanks for your time. We went with someone else.' };
    expect(await fileEmail(db, plain, model({ reason: 'Went with someone else.' }))).toBe('needs_review');
    expect(await db.select().from(schema.emails).where(eq(schema.emails.id, rejection.id))).toMatchObject([
      { state: 'pending', kind: 'rejected', judgedBy: 'test-model', confidence: 0.9 },
    ]);
  });

  it('only asks the model about emails that name a company on the list', async () => {
    await add('Globex');
    expect(await fileEmail(db, rejection, model({}))).toBe('no_match');
    expect(asked).toEqual([]);
  });

  it('sets aside emails the model calls unrelated, and does not ask again', async () => {
    await add('Acme');
    const newsletter = { ...rejection, subject: 'Acme news', text: 'Our product update for December.' };
    expect(await fileEmail(db, newsletter, model({ kind: 'unrelated' }))).toBe('dismissed');
    expect(await pendingEmails(db)).toEqual([]);
    expect(await fileEmail(db, newsletter, model({}))).toBe('duplicate');
    expect(asked).toHaveLength(1);
  });

  it('flags a reply when word matching reads it differently, and never files it quietly', async () => {
    await add('Acme');
    expect(await fileEmail(db, rejection, model({ kind: 'received' }))).toBe('needs_review');
    const [email] = await pendingEmails(db);
    expect(email).toMatchObject({ kind: 'received', wordsKind: 'rejected', phrase: 'für andere * entschieden' });
    expect(contradicts(email)).toBe(true);
  });

  it('shows a reply the model calls unrelated when word matching found a meaning in it', async () => {
    await add('Acme');
    expect(await fileEmail(db, rejection, model({ kind: 'unrelated' }))).toBe('needs_review');
    expect(contradicts((await pendingEmails(db))[0])).toBe(true);
  });

  it('does not flag a reply when word matching found nothing', async () => {
    await add('Acme');
    const plain = { ...rejection, text: 'We went with someone else.' };
    await fileEmail(db, plain, model({}));
    expect(contradicts((await pendingEmails(db))[0])).toBe(false);
  });

  it('asks the model again about replies still waiting, without deciding them', async () => {
    await add('Acme');
    await fileEmail(db, rejection);
    const [result] = await rejudgePending(db, model({ kind: 'interview', confidence: 0.8 }));
    expect(result).toMatchObject({ before: 'rejected', verdict: 'interview', wordsKind: 'rejected' });
    const [email] = await db.select().from(schema.emails).where(eq(schema.emails.id, rejection.id));
    expect(email).toMatchObject({ kind: 'interview', judgedBy: 'test-model', confidence: 0.8, state: 'pending' });
    expect(contradicts(email)).toBe(true);
  });

  it('uses word matching when the model cannot be reached', async () => {
    await add('Acme');
    expect(await fileEmail(db, rejection, model(new Error('offline')))).toBe('needs_review');
    expect(await db.select().from(schema.emails).where(eq(schema.emails.id, rejection.id))).toMatchObject([
      { state: 'pending', kind: 'rejected', judgedBy: '', phrase: 'für andere * entschieden' },
    ]);
  });

  it('offers a model only when its key is set', () => {
    expect(availableJudges({}).map((j) => j.name)).toEqual(['words']);
    const withKey = availableJudges({ TYPESAFE_API_KEY: 'k' });
    expect(withKey.map((j) => j.name)).toEqual(['words', 'jev']);
    expect(availableJudges({ OPENCODE_API_KEY: 'k', AI_MODEL: 'some-model' }).map((j) => j.name)).toEqual(['words', 'jev', 'chat']);
  });

  it('remembers the choice made in Settings', async () => {
    expect(await chosenJudge(db)).toBe('words');
    await chooseJudge(db, 'jev');
    expect(await chosenJudge(db)).toBe('jev');
  });
});

describe('syncing Gmail', () => {
  process.env.BETTER_AUTH_SECRET ??= 'test secret';
  const start = new Date('2026-12-11T09:00:00Z');
  const later = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  const quick = { pause: async () => {} };

  const message = (id: string, from = 'Jobs <jobs@acme.de>', text = rejection.text, subject = 'Ihre Bewerbung', at = start) => ({
    id,
    internalDate: String(at.getTime()),
    payload: {
      mimeType: 'text/plain',
      headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }],
      body: { data: Buffer.from(text).toString('base64url') },
    },
  });

  /** Search finds `ids`. Mail added later with `arrive` shows up in the history. */
  function fakeGmail(ids: string[]) {
    const queries: string[] = [];
    const downloads: string[] = [];
    const texts: Record<string, { text: string; subject?: string }> = {};
    const received: Record<string, Date> = {};
    let failOn = '';
    let historyGone = false;
    let arrived = 0;
    const added: { id: string; labelIds: string[] }[] = [];
    const client: GmailClient = {
      async list(query) {
        queries.push(query);
        return { ids };
      },
      async get(id) {
        if (id === failOn) throw new GmailProblem('slow down', 15 * 60_000);
        downloads.push(id);
        return message(id, undefined, texts[id]?.text, texts[id]?.subject, received[id]);
      },
      async historyId() {
        return String(added.length);
      },
      async history(start) {
        if (historyGone) throw new HistoryGone();
        return { added: added.slice(Number(start)), historyId: String(added.length) };
      },
    };
    return {
      client,
      queries,
      downloads,
      failOn: (id: string) => (failOn = id),
      forgetHistory: () => (historyGone = true),
      arrive: (id: string, text = rejection.text, labelIds = ['INBOX'], subject?: string) => {
        texts[id] = { text, subject };
        // Each new message arrives a moment after the one before, as mail does.
        received[id] = new Date(start.getTime() + ++arrived);
        added.push({ id, labelIds });
      },
    };
  }

  beforeEach(async () => {
    await saveAccount(db, 'me@example.com', 'refresh-token');
  });

  it('downloads each email once', async () => {
    await add('Acme');
    const gmail = fakeGmail(['m1']);
    expect(await syncGmail(db, gmail.client, { ...quick, now: start })).toMatchObject({ downloaded: 1, filed: 1 });
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(5) })).toMatchObject({ listed: 0, downloaded: 0 });
    expect(gmail.downloads).toEqual(['m1']);
  });

  it('downloads a few per run, so a backlog clears gradually', async () => {
    const ids = Array.from({ length: DOWNLOADS_PER_RUN + 5 }, (_, i) => `m${i}`);
    const gmail = fakeGmail(ids);
    expect(await syncGmail(db, gmail.client, { ...quick, now: start })).toMatchObject({ downloaded: DOWNLOADS_PER_RUN, waiting: 5 });
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(5) })).toMatchObject({ downloaded: 5, waiting: 0 });
  });

  it('reads new mail from the history, without searching again', async () => {
    await add('Acme');
    const gmail = fakeGmail([]);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    gmail.arrive('m2');
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(1) })).toMatchObject({ listed: 1, filed: 1 });
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(2) })).toMatchObject({ listed: 0, downloaded: 0 });
    expect(gmail.queries).toHaveLength(1);
  });

  it('reads new mail before older mail still waiting', async () => {
    const ids = Array.from({ length: DOWNLOADS_PER_RUN + 5 }, (_, i) => `old${i}`);
    const gmail = fakeGmail(ids);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    gmail.arrive('new');
    await syncGmail(db, gmail.client, { ...quick, now: later(1) });
    expect(gmail.downloads[DOWNLOADS_PER_RUN]).toBe('new');
  });

  it('skips sent, promotional and spam mail without downloading it', async () => {
    const gmail = fakeGmail([]);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    gmail.arrive('sent', rejection.text, ['SENT']);
    gmail.arrive('ad', rejection.text, ['INBOX', 'CATEGORY_PROMOTIONS']);
    gmail.arrive('spam', rejection.text, ['SPAM']);
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(1) })).toMatchObject({ listed: 0 });
    expect(gmail.downloads).toEqual([]);
  });

  it('keeps only the id of mail that is not about a job', async () => {
    const gmail = fakeGmail([]);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    gmail.arrive('pizza', 'Your order is on its way.', ['INBOX'], 'Pizza Roma');
    gmail.arrive('job', 'Thank you for your application.');
    await syncGmail(db, gmail.client, { ...quick, now: later(1) });
    const kept = Object.fromEntries((await db.select().from(schema.gmailMessages)).map((m) => [m.id, m]));
    expect(kept.pizza).toMatchObject({ from: '', subject: '', text: '' });
    expect(kept.pizza.fetchedAt).not.toBeNull();
    expect(kept.job.text).toContain('Thank you');
  });

  it('searches from the last run when Gmail no longer has the history', async () => {
    const gmail = fakeGmail([]);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    gmail.forgetHistory();
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(10 * 24 * 60) })).toMatchObject({ state: 'done' });
    const after = (query: string) => Number(/after:(\d+)/.exec(query)![1]) * 1000;
    expect(after(gmail.queries[0])).toBe(start.getTime() - 365 * 86_400_000);
    expect(after(gmail.queries[1])).toBe(start.getTime() - 60 * 60_000);
  });

  it('moves on when an email was deleted before it was read', async () => {
    const gmail = fakeGmail(['gone', 'm1']);
    gmail.client.get = async (id) => (id === 'gone' ? null : message(id));
    expect(await syncGmail(db, gmail.client, { ...quick, now: start })).toMatchObject({ state: 'done', waiting: 0 });
  });

  it('finds an email again when its company is added later, without asking Gmail', async () => {
    const gmail = fakeGmail(['m1']);
    // About an application, but with no phrase that says what happened.
    gmail.client.get = async (id) => message(id, 'Jobs <jobs@acme.de>', 'Zu Ihrer Bewerbung melden wir uns bald.', 'Hallo');
    expect(await syncGmail(db, gmail.client, { ...quick, now: start })).toMatchObject({ downloaded: 1, filed: 0 });
    await add('Acme');
    expect(await rematchCached(db, later(60))).toBe(1);
    expect(await pendingEmails(db)).toHaveLength(1);
  });

  it('finds applications to companies not on the board, and adds them at their latest stage', async () => {
    const gmail = fakeGmail([]);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    gmail.arrive('thanks', 'Thank you for applying to Initech! We will review your application.', ['INBOX'], 'Thank you for applying to Initech!');
    gmail.arrive('no', 'Leider haben wir uns für andere Kandidaten entschieden.', ['INBOX'], 'Initech | Ihre Bewerbung');
    await syncGmail(db, gmail.client, { ...quick, now: later(1) });
    const [found] = await foundApplications(db);
    expect(found).toMatchObject({ company: 'Initech', status: 'rejected', ids: ['thanks', 'no'] });
    expect(await pendingEmails(db)).toEqual([]);

    const jobId = await addFound(db, found.ids, 'Initech', 'Developer');
    const { job, emails } = (await getJob(db, jobId!))!;
    expect(job).toMatchObject({ company: 'Initech', title: 'Developer', status: 'rejected' });
    expect(emails).toHaveLength(2);
    expect(await foundApplications(db)).toEqual([]);
  });

  it('turns a found application into a reply to check when its company is added', async () => {
    const gmail = fakeGmail([]);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    gmail.arrive('thanks', 'Thank you for applying to Initech!', ['INBOX'], 'Thank you for applying to Initech!');
    await syncGmail(db, gmail.client, { ...quick, now: later(1) });
    await add('Initech');
    expect(await rematchCached(db, later(2))).toBe(1);
    expect(await foundApplications(db)).toEqual([]);
    expect(await pendingEmails(db)).toHaveLength(1);
  });

  it('rolls back the job and status history when a found email cannot be filed', async () => {
    await db.insert(schema.emails).values({
      id: 'found-rejection', from: 'jobs@example.com', subject: 'Your application',
      excerpt: '', receivedAt: start, kind: 'rejected', phrase: '', company: 'Example', state: 'found',
    });
    await db.execute(sql`alter table emails add constraint file_failure check (state <> 'accepted')`);

    await expect(addFound(db, ['found-rejection'], 'Example', 'Developer')).rejects.toThrow();
    expect(await listJobs(db)).toEqual([]);
    expect(await db.$count(schema.statusEvents)).toBe(0);
    expect(await foundApplications(db)).toMatchObject([{ ids: ['found-rejection'] }]);
  });

  it('reuses the company list while rematching cached messages', async () => {
    await add('Example');
    await db.insert(schema.gmailMessages).values([
      { id: 'id-only', receivedAt: start, fetchedAt: start },
      ...['first', 'second', 'third'].map((id) => ({
        id, subject: 'Your application at Example', text: 'Thank you for applying.',
        receivedAt: start, fetchedAt: start,
      })),
    ]);
    queries.length = 0;

    expect(await rematchCached(db, start)).toBe(3);
    expect(queries.filter((query) => query.includes('from "jobs"'))).toHaveLength(2);
  });

  it('searches back a year once, for an account connected before', async () => {
    const gmail = fakeGmail([]);
    await db.update(schema.gmailAccount).set({ listedUntil: start, historyId: '0' });
    await syncGmail(db, gmail.client, { ...quick, now: later(1) });
    await syncGmail(db, gmail.client, { ...quick, now: later(2) });
    expect(gmail.queries).toHaveLength(1);
    expect(gmail.queries[0]).toMatch(/after:\d+ before:\d+$/);
  });

  it('checks emails downloaded earlier for applications, asking the model once each', async () => {
    const asked: string[] = [];
    const judge: Judge = async (email) => {
      asked.push(email.subject);
      return { kind: 'received', phrase: '', judgedBy: 'test-model', confidence: 0.9, reason: '' };
    };
    await db.insert(schema.gmailMessages).values({
      id: 'old',
      from: 'Careers <jobs@initech.example>',
      subject: 'Your application',
      text: 'We received your application.',
      receivedAt: later(-60),
      fetchedAt: later(-60),
    });
    expect(await discoverCached(db, judge, 40, start)).toEqual({ checked: 1, found: 1, left: 0 });
    expect(await discoverCached(db, judge, 40, start)).toEqual({ checked: 0, found: 0, left: 0 });
    expect(asked).toHaveLength(1);
    expect((await foundApplications(db))[0]).toMatchObject({ company: 'Initech' });
  });

  it('migrates indexes for Gmail discovery order and expiry', async () => {
    const indexes = await db.select({ definition: sql<string>`indexdef` })
      .from(sql`pg_indexes`)
      .where(sql`tablename = 'gmail_messages'`);

    expect(indexes.map(({ definition }) => definition)).toEqual(expect.arrayContaining([
      expect.stringMatching(/gmail_messages_received.*\(received_at\)$/),
      expect.stringMatching(/gmail_messages_discovery.*\(received_at DESC\).*WHERE.*fetched_at IS NOT NULL.*judged_at IS NULL/),
    ]));
  });

  it('loads found applications without their email excerpts or model reasons', async () => {
    await db.insert(schema.emails).values({
      id: 'found-example',
      from: 'jobs@example.com',
      subject: 'Your application',
      excerpt: 'Thanks for applying.',
      receivedAt: start,
      kind: 'received',
      phrase: '',
      reason: 'Receipt',
      company: 'Example',
      state: 'found',
    });
    queries.length = 0;

    expect(await foundApplications(db)).toMatchObject([{ company: 'Example', ids: ['found-example'] }]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toMatch(/\b(excerpt|reason|judged_by)\b/);
  });

  it('shows a found card’s emails newest first, the newer email setting the stage and the older one flagged', async () => {
    const at = (day: string) => new Date(`${day}T09:00:00Z`);
    await db.insert(schema.emails).values([
      {
        id: 'older', from: 'Careers <jobs@initech.example>', subject: 'Your application', excerpt: 'We received your application.',
        receivedAt: at('2026-11-01'), kind: 'received', wordsKind: 'rejected', phrase: 'für andere * entschieden',
        company: 'Initech', role: 'Developer', state: 'found',
      },
      {
        id: 'newer', from: 'Careers <jobs@initech.example>', subject: 'Initech | Your application', excerpt: 'Unfortunately we are not moving forward.',
        receivedAt: at('2026-11-20'), kind: 'rejected', wordsKind: 'rejected', phrase: 'not moving forward',
        company: 'Initech', role: 'Developer', state: 'found',
      },
      // Decided in another tab: it must not show up as stale evidence.
      {
        id: 'filed', from: '', subject: 'Gone', excerpt: '', receivedAt: at('2026-11-25'), kind: 'rejected', wordsKind: null, phrase: '',
        company: 'Initech', state: 'accepted',
      },
    ]);
    queries.length = 0;
    const [found] = await foundApplications(db);
    expect(found).toMatchObject({ company: 'Initech', status: 'rejected', disputed: true, ids: ['older', 'newer'] });
    expect(queries).toHaveLength(1);

    queries.length = 0;
    const evidence = await foundEmailEvidence(db, [...found.ids, 'filed']);
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toMatch(/\b(reason|judged_by|confidence|job_id)\b/);
    expect(evidence.deciding).toBe('newer');
    expect(evidence.messages.map((email) => email.id)).toEqual(['newer', 'older']);
    expect(evidence.messages[0]).toMatchObject({ kind: 'rejected', when: '20 Nov 2026', partial: false });
    expect(evidence.messages[1]).toMatchObject({ kind: 'received', wordsKind: 'rejected', phrase: 'für andere * entschieden' });
    expect(contradicts(evidence.messages[1])).toBe(true);

    // The Add mutation takes the same newest email as the deciding one.
    const jobId = await addFound(db, found.ids, 'Initech', 'Developer');
    const { job, events } = (await getJob(db, jobId!))!;
    expect(job.status).toBe('rejected');
    // Applied is the first email's day and the rejection the deciding email's, not the day it was added.
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'applied', at: at('2026-11-01') }),
      expect.objectContaining({ status: 'rejected', at: at('2026-11-20') }),
    ]));
  });

  it('dates a found application from its first confirmation, not from the day it was added', async () => {
    const at = (day: string) => new Date(`${day}T09:00:00Z`);
    const confirmation = {
      from: 'LinkedIn <jobs-noreply@linkedin.com>', subject: 'Your application was sent to Kake',
      excerpt: 'Your application was sent to Kake.', kind: 'received' as const, phrase: '',
      company: 'Kake', role: 'Developer', state: 'found' as const,
    };
    await db.insert(schema.emails).values([
      { ...confirmation, id: 'kake-sep', receivedAt: at('2026-09-05') },
      { ...confirmation, id: 'kake-nov', receivedAt: at('2026-11-04') },
    ]);
    const [found] = await foundApplications(db);
    // Two confirmations say the application went out twice, never that it was rejected.
    expect(found).toMatchObject({ status: 'applied', ids: ['kake-sep', 'kake-nov'] });

    const jobId = await addFound(db, found.ids, 'Kake', 'Developer');
    const { job, events, emails } = (await getJob(db, jobId!))!;
    expect(job).toMatchObject({ status: 'applied', appliedAt: at('2026-09-05') });
    expect(events).toEqual([expect.objectContaining({ status: 'applied', at: at('2026-09-05') })]);
    expect(emails.map((email) => email.id).sort()).toEqual(['kake-nov', 'kake-sep']);
  });

  it('lets the same email decide a found card when two arrive at once', async () => {
    const receivedAt = new Date('2026-11-10T09:00:00Z');
    const base = { from: 'jobs@tieco.example', excerpt: '', receivedAt, phrase: '', company: 'Tieco', role: '' };
    await db.insert(schema.emails).values([
      { ...base, id: 'a', subject: 'Thanks', kind: 'received', state: 'found' },
      { ...base, id: 'b', subject: 'No', kind: 'rejected', state: 'found' },
    ]);
    const [found] = await foundApplications(db);
    expect(found).toMatchObject({ status: 'rejected', ids: ['a', 'b'] });
    expect((await foundEmailEvidence(db, found.ids)).deciding).toBe('b');

    const jobId = await addFound(db, found.ids, 'Tieco', 'Developer');
    expect((await getJob(db, jobId!))!.job.status).toBe('rejected');
  });

  it('returns a found email without an excerpt, and marks a capped one', async () => {
    const receivedAt = new Date('2026-11-10T09:00:00Z');
    await db.insert(schema.emails).values([
      { id: 'blank', from: '', subject: 'No body', excerpt: '', receivedAt, kind: 'interview', phrase: '', company: 'Blankco', state: 'found' },
      { id: 'long', from: 'Jobs', subject: 'Long', excerpt: 'x'.repeat(600), receivedAt, kind: 'received', phrase: '', company: 'Blankco', state: 'found' },
    ]);
    const { messages } = await foundEmailEvidence(db, ['blank', 'long']);
    expect(messages.find((email) => email.id === 'blank')).toMatchObject({ excerpt: '', partial: false });
    expect(messages.find((email) => email.id === 'long')!.partial).toBe(true);
  });

  it('waits when Gmail asks to slow down, and keeps the queue', async () => {
    const gmail = fakeGmail(['m1', 'm2', 'm3']);
    gmail.failOn('m2');
    expect(await syncGmail(db, gmail.client, { ...quick, now: start })).toMatchObject({ state: 'problem', downloaded: 1, waiting: 2 });
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(5) })).toMatchObject({ state: 'paused' });
    gmail.failOn('');
    expect(await syncGmail(db, gmail.client, { ...quick, now: later(16) })).toMatchObject({ state: 'done', downloaded: 2 });
    expect(gmail.downloads).toEqual(['m1', 'm2', 'm3']);
  });

  it('forgets cached emails after a year', async () => {
    const gmail = fakeGmail(['m1']);
    await syncGmail(db, gmail.client, { ...quick, now: start });
    await syncGmail(db, fakeGmail([]).client, { ...quick, now: later(366 * 24 * 60) });
    expect(await db.select().from(schema.gmailMessages)).toEqual([]);
  });

  it('stores the refresh token encrypted', async () => {
    const [account] = await db.select().from(schema.gmailAccount);
    expect(account.refreshToken).not.toContain('refresh-token');
    expect(unseal(account.refreshToken)).toBe('refresh-token');
    const [iv, tag, data] = seal('x').split('.');
    expect(() => unseal([iv, tag, `A${data}`].join('.'))).toThrow();
  });
});

describe('reading what an email means', () => {
  it.each([
    ['Leider müssen wir dir mitteilen, dass wir uns für einen anderen Bewerber entschieden haben.', 'rejected'],
    ['Wir können Ihre Bewerbung leider nicht berücksichtigen.', 'rejected'],
    ['Wir wünschen Dir für Deine weitere Suche alles Gute!', 'rejected'],
    ['Thank you for applying. After the interview, we have decided to move forward with other candidates.', 'rejected'],
    ['Unfortunately, we won’t be moving forward with your application.', 'rejected'],
    ['Thank you for applying! We’d love to invite you to a first interview.', 'interview'],
    ['Wir laden dich herzlich zu einem Gespräch mit unserem Team ein.', 'interview'],
    ['We are thrilled and pleased to offer you the position.', 'offer'],
    ['Anbei erhältst du deinen Arbeitsvertrag.', 'offer'],
    ['We have received your application. Unfortunately we cannot reply to everyone individually.', 'received'],
    ['Deine Bewerbung ist bei uns eingegangen.', 'received'],
    ['Thanks for applying! In the meantime, we invite you to learn more about us on our website.', 'received'],
    ['We would like to invite you for a short call next week.', 'interview'],
    ['Our office moved to a new address.', undefined],
  ])('%s', (text, meaning) => {
    expect(findMeaning(text)?.meaning).toBe(meaning);
  });
});

describe('guessing the company an application email is about', () => {
  const mail = (from: string, subject: string, text = '') => ({ from, subject, text });
  it.each([
    [mail('LinkedIn <jobs-noreply@linkedin.com>', 'Slim, your application was sent to Initech'), 'Initech'],
    [mail('Careers <noreply@ats.example>', 'Thank you for applying to Initech!'), 'Initech'],
    [mail('Hiring <x@greenhouse-mail.io>', 'Initech | Your application'), 'Initech'],
    [mail('Anna Muster <initech-gmbh-jobs@m.personio.de>', 'Deine Bewerbung als Developer'), 'Initech GmbH'],
    [mail('Initech Hiring Team <no-reply@ashbyhq.com>', 'Thanks for your interest'), 'Initech'],
    [mail('jane.doe@initech.de', 'Ihre Bewerbung vom 19.09.2026'), 'Initech'],
    [mail('Careers <noreply@greenhouse-mail.io>', 'Thank you for your application', 'We are glad about your interest in us.'), ''],
    [mail('LinkedIn <jobs-noreply@linkedin.com>', 'Your application to Engineer (TypeScript) | Remote | bis 85.000 € at Initech'), 'Initech'],
    [mail('Ann <ann@initech.example>', 'Thanks', 'Thank you for applying to the UI/UX Engineer role at Initech Labs. Sadly…'), 'Initech Labs'],
    [mail('Indeed <noreply@indeed.com>', 'Die Anzeige für eine Stelle als Developer (m/w/d) bei Initech GmbH wurde geschlossen.'), 'Initech GmbH'],
    [mail('Ann <ann@initech.de>', 'AW: Bewerbung auf die Stellenanzeige "Developer"'), 'Initech'],
  ])('%o', (email, company) => {
    expect(guessCompany(email)).toBe(company);
  });

  it('reads the role, and not the company, from the subject', () => {
    expect(guessRole(mail('x@initech.de', 'Ihre Bewerbung als Product Engineer (m/w/d)'))).toBe('Product Engineer');
    expect(guessRole(mail('x@lio.example', 'We got your application for Lio!'), 'Lio')).toBe('');
    expect(guessRole(mail('x@linkedin.com', 'Your application to Senior Engineer (TypeScript) | Remote at Initech'))).toBe('Senior Engineer');
  });
});

describe('reading a Gmail message', () => {
  const b64 = (s: string, encoding: BufferEncoding = 'utf8') => Buffer.from(s, encoding).toString('base64url');
  const read = (payload: object) => readGmail(gmailMessage.parse({ id: 'm1', internalDate: '1780000000000', payload }));

  it('prefers the plain text and leaves attachments out', () => {
    const got = read({
      mimeType: 'multipart/mixed',
      headers: [{ name: 'From', value: 'jobs@acme.de' }, { name: 'Subject', value: 'Ihre Bewerbung' }],
      parts: [
        { mimeType: 'multipart/alternative', parts: [
          { mimeType: 'text/plain', body: { data: b64('Für Sie') } },
          { mimeType: 'text/html', body: { data: b64('<p>HTML</p>') } },
        ] },
        { mimeType: 'text/plain', filename: 'cv.txt', body: { data: b64('attachment') } },
      ],
    });
    expect(got).toEqual({ id: 'm1', from: 'jobs@acme.de', subject: 'Ihre Bewerbung', text: 'Für Sie', receivedAt: new Date(1780000000000) });
  });

  it('reads emails that only have HTML', () => {
    const html = '<style>p{color:red}</style><p>F&uuml;r &amp;#8364;</p><p>Gr&#252;&szlig;e</p>';
    expect(read({ mimeType: 'text/html', body: { data: b64(html) } }).text.replace(/\s+/g, ' ').trim()).toBe('Für &#8364; Grüße');
  });

  it('reads older encodings', () => {
    const headers = [{ name: 'Content-Type', value: 'text/plain; charset="iso-8859-1"' }];
    expect(read({ mimeType: 'text/plain', headers, body: { data: b64('für', 'latin1') } }).text).toBe('für');
  });
});

describe('bulk actions', () => {
  const mail = (id: string, over: Partial<typeof schema.emails.$inferInsert> = {}) =>
    db.insert(schema.emails).values({
      id, from: 'HR <jobs@example.com>', subject: id, excerpt: '', receivedAt: new Date('2026-12-01'),
      kind: 'interview', phrase: '', judgedBy: '', reason: '', state: 'pending', ...over,
    });
  const statusOf = async (id: string) => (await getJob(db, id))!.job.status;
  const jobIds = async () => (await listJobs(db)).map((j) => j.id).sort();

  it('moves jobs together, skips the ones already there, and syncs each change', async () => {
    const [a, b, c] = [await add('A'), await add('B'), await add('C', 'Dev', 'saved')];
    const cursor = (await pullChanges(db, 0)).cursor;
    const { moved } = await moveJobs(db, [a, b, c, 'gone'], 'interviewing');
    expect(moved.map((m) => [m.id, m.from]).sort()).toEqual([[a, 'applied'], [b, 'applied'], [c, 'saved']].sort());
    expect(await Promise.all([a, b, c].map(statusOf))).toEqual(['interviewing', 'interviewing', 'interviewing']);
    expect((await moveJobs(db, [a, b], 'interviewing')).moved).toEqual([]);
    const pulled = (await pullChanges(db, cursor)).changes;
    expect(pulled.map((ch) => ch.kind === 'upsert' && ch.job.status)).toEqual(['interviewing', 'interviewing', 'interviewing']);
  });

  it('leaves a job that was deleted since the page was drawn', async () => {
    const [a, b] = [await add('A'), await add('B')];
    await deleteJob(db, b);
    expect((await moveJobs(db, [a, b], 'rejected')).moved.map((m) => m.id)).toEqual([a]);
    expect(await deleteJobs(db, [a, b])).toEqual({ deleted: [a] });
  });

  it('undoes a move, keeps the date sent, and skips a job moved again since', async () => {
    const [a, b] = [await add('A'), await add('B')];
    const sent = (await getJob(db, a))!.job.appliedAt;
    const { moved } = await moveJobs(db, [a, b], 'saved');
    expect((await getJob(db, a))!.job.appliedAt).toBeNull();
    await setStatus(db, b, 'offer');
    expect(await revertMoves(db, moved)).toEqual({ reverted: 1 });
    expect(await statusOf(a)).toBe('applied');
    expect((await getJob(db, a))!.job.appliedAt).toEqual(sent);
    expect(await statusOf(b)).toBe('offer');
  });

  it('deletes jobs, tells the extension, and brings them back when undone', async () => {
    const [a, b] = [await add('A'), await add('B')];
    const cursor = (await pullChanges(db, 0)).cursor;
    expect((await deleteJobs(db, [a, b, a])).deleted.sort()).toEqual([a, b].sort());
    expect(await listJobs(db)).toEqual([]);
    expect((await pullChanges(db, cursor)).changes.map((c) => c.kind)).toEqual(['delete', 'delete']);

    const back = (await pullChanges(db, 0)).cursor;
    expect((await restoreJobs(db, [a, b, 'unknown'])).restored.sort()).toEqual([a, b].sort());
    expect(await jobIds()).toEqual([a, b].sort());
    expect((await pullChanges(db, back)).changes.map((c) => c.kind)).toEqual(['upsert', 'upsert']);
  });

  it('does not restore a job that was added again in the meantime', async () => {
    const a = await add('A');
    await deleteJobs(db, [a]);
    const again = await add('A');
    expect(await restoreJobs(db, [a])).toEqual({ restored: [] });
    expect(await jobIds()).toEqual([again]);
  });

  it('files replies under the jobs chosen, applies the statuses chosen, and undoes both', async () => {
    const [a, b] = [await add('A'), await add('B')];
    await mail('m1', { jobId: a, receivedAt: new Date('2026-12-01') });
    await mail('m2', { jobId: a, kind: 'offer', receivedAt: new Date('2026-12-02') });
    await mail('m3', { jobId: b });
    const result = await acceptReplies(db, [
      { emailId: 'm2', jobId: a, status: 'offer' },
      { emailId: 'm1', jobId: a, status: 'interviewing' },
      { emailId: 'm3', jobId: b, status: null },
    ]);
    expect(result.skipped).toBe(0);
    expect(await pendingEmails(db)).toEqual([]);
    // The newest reply decides where the job ends up.
    expect(await statusOf(a)).toBe('offer');
    expect(await statusOf(b)).toBe('applied');
    expect(result.accepted.map((r) => r.emailId)).toEqual(['m1', 'm3', 'm2']);

    expect(await undoAcceptedReplies(db, result.accepted)).toEqual({ restored: 3 });
    expect(await statusOf(a)).toBe('applied');
    expect((await pendingEmails(db)).map((e) => e.id).sort()).toEqual(['m1', 'm2', 'm3']);
  });

  it('dates a confirmed reply in bulk by when it arrived', async () => {
    const a = await add('A');
    await mail('m1', { jobId: a, kind: 'rejected', receivedAt: new Date('2026-11-20T09:00:00Z') });
    await acceptReplies(db, [{ emailId: 'm1', jobId: a, status: 'rejected' }]);
    expect((await getJob(db, a))!.events).toContainEqual(
      expect.objectContaining({ status: 'rejected', at: new Date('2026-11-20T09:00:00Z') }),
    );
  });

  it('skips replies already decided, and replies for a job deleted since', async () => {
    const [a, b] = [await add('A'), await add('B')];
    await mail('m1', { jobId: a });
    await mail('m2', { jobId: b });
    await mail('m3', { jobId: a });
    await acceptEmail(db, 'm1', a, null);
    await deleteJob(db, b);
    const result = await acceptReplies(db, [
      { emailId: 'm1', jobId: a, status: 'rejected' },
      { emailId: 'm2', jobId: b, status: 'rejected' },
      { emailId: 'm3', jobId: a, status: 'rejected' },
    ]);
    expect(result.accepted.map((r) => r.emailId)).toEqual(['m3']);
    expect(result.skipped).toBe(2);
    expect(await statusOf(a)).toBe('rejected');
  });

  it('does not undo a reply whose job moved on after it was filed', async () => {
    const a = await add('A');
    await mail('m1', { jobId: a });
    const { accepted } = await acceptReplies(db, [{ emailId: 'm1', jobId: a, status: 'interviewing' }]);
    await setStatus(db, a, 'offer');
    expect(await undoAcceptedReplies(db, accepted)).toEqual({ restored: 1 });
    expect(await statusOf(a)).toBe('offer');
    expect((await pendingEmails(db)).map((e) => e.id)).toEqual(['m1']);
  });

  it('ignores only the emails still waiting, and puts them back', async () => {
    await mail('p1');
    await mail('p2');
    await mail('f1', { state: 'found', company: 'Initech' });
    await mail('done', { state: 'accepted' });
    expect((await ignoreEmails(db, ['p1', 'p2', 'f1', 'done', 'nope'], 'pending')).ignored.sort()).toEqual(['p1', 'p2']);
    expect(await pendingEmails(db)).toEqual([]);
    expect(await foundApplications(db)).toHaveLength(1);
    expect(await restoreIgnored(db, ['p1', 'f1'], 'pending')).toEqual({ restored: 1 });
    expect((await pendingEmails(db)).map((e) => e.id)).toEqual(['p1']);
  });

  it('adds found applications as jobs at their latest stage, and removes them again on undo', async () => {
    await mail('i1', { state: 'found', company: 'Initech', kind: 'received', receivedAt: new Date('2026-11-01') });
    await mail('i2', { state: 'found', company: 'Initech', kind: 'rejected', receivedAt: new Date('2026-11-20') });
    await mail('h1', { state: 'found', company: 'Hooli', kind: 'interview' });
    const groups = (await foundApplications(db)).map((g) => ({ ids: g.ids, company: g.company, role: 'Developer' }));
    const { added, skipped } = await addFoundGroups(db, [...groups, { ids: ['gone'], company: 'Nobody', role: '' }]);
    expect(skipped).toBe(1);
    expect(added).toHaveLength(2);
    expect(await foundApplications(db)).toEqual([]);
    const jobs = await listJobs(db);
    expect(jobs.map((j) => [j.company, j.status]).sort()).toEqual([['Hooli', 'interviewing'], ['Initech', 'rejected']]);

    expect(await undoAddedFound(db, added)).toEqual({ restored: 2 });
    expect(await listJobs(db)).toEqual([]);
    expect((await foundApplications(db)).map((g) => g.company).sort()).toEqual(['Hooli', 'Initech']);
  });

  it('keeps a job on undo when it was on the board already, or got a reply since', async () => {
    const existing = await add('Initech', 'Developer');
    await mail('i1', { state: 'found', company: 'Initech', kind: 'received' });
    const first = await addFoundGroups(db, [{ ids: ['i1'], company: 'Initech', role: 'Developer' }]);
    expect(first.added[0]).toMatchObject({ jobId: existing, created: false });
    await undoAddedFound(db, first.added);
    expect(await jobIds()).toEqual([existing]);

    await mail('h1', { state: 'found', company: 'Hooli', kind: 'received' });
    const second = await addFoundGroups(db, [{ ids: ['h1'], company: 'Hooli', role: '' }]);
    await mail('h2', { jobId: second.added[0].jobId, state: 'accepted' });
    await undoAddedFound(db, second.added);
    expect(await jobIds()).toContain(second.added[0].jobId);
  });

  it('does not move a job back when an older application’s rejection is added', async () => {
    const existing = await add('Kake', 'Developer');
    await setStatus(db, existing, 'offer', new Date('2026-11-10'));
    await mail('old', { state: 'found', company: 'Kake', role: 'Developer', kind: 'rejected', receivedAt: new Date('2026-09-05') });

    const result = await addFoundGroups(db, [{ ids: ['old'], company: 'Kake', role: 'Developer' }]);

    expect(result.added).toMatchObject([{ jobId: existing, created: false }]);
    expect(await statusOf(existing)).toBe('offer');
    expect((await getJob(db, existing))!.events.some((event) => event.status === 'rejected')).toBe(false);
  });

  it('announces each change to open pages', async ({ onTestFinished }) => {
    const heard: string[] = [];
    const stop = await db.$client.listen('jobfill_changed', () => heard.push('changed'));
    onTestFinished(() => stop());
    const a = await add('A');
    heard.length = 0;
    await mail('p1');
    await ignoreEmails(db, ['p1'], 'pending');
    await moveJobs(db, [a], 'offer');
    await vi.waitFor(() => expect(heard.length).toBeGreaterThanOrEqual(2));
  });
});

describe('scheduled activities', () => {
  // December in Europe/Berlin, so `now` is the 12th of December in the owner's calendar.
  const now = new Date('2026-12-12T10:00:00Z');
  const item = (day: string, over: Partial<ActivityInput> = {}): ActivityInput =>
    ({ kind: 'follow-up', day, time: null, notes: '', ...over });

  it('loads Today’s schedule in one narrow query, without deleted or closed jobs', async () => {
    const live = await add('Acme');
    const closed = await add('Closed Co');
    const gone = await add('Gone Co');
    await setStatus(db, closed, 'rejected');
    await deleteJob(db, gone);
    await addActivity(db, live, item('2026-12-12', { notes: 'Ask for feedback' }));
    await addActivity(db, live, item('2026-12-15', { kind: 'interview', time: '14:30' }));
    await addActivity(db, closed, item('2026-12-13', { kind: 'deadline' }));
    await addActivity(db, gone, item('2026-12-12'));
    queries.length = 0;

    const due = await dueActivities(db, now);
    expect(due.map((a) => [a.company, a.day, a.kind])).toEqual([
      ['Acme', '2026-12-12', 'follow-up'],
      ['Acme', '2026-12-15', 'interview'],
    ]);
    expect(due[0]).toMatchObject({ notes: 'Ask for feedback', time: null, title: 'Developer' });
    expect(due[1]).toMatchObject({ time: '14:30' });
    expect(queries).toHaveLength(1);
    // Only what Today draws: the query filters on job columns but never reads them.
    const selected = queries[0].slice(0, queries[0].indexOf(' from '));
    expect(selected).not.toMatch(/completed_at|updated_at|created_at|location|url_key|applied_at|"jobs"\."notes"|"jobs"\."status"/);
  });

  it('keeps every overdue item, today and seven days ahead, and nothing later', async () => {
    const id = await add('Acme');
    for (const day of ['2026-12-05', '2026-12-12', '2026-12-18', '2026-12-19', '2026-12-20']) {
      await addActivity(db, id, item(day));
    }
    const due = await dueActivities(db, now);
    expect(due.map((a) => a.day)).toEqual(['2026-12-05', '2026-12-12', '2026-12-18', '2026-12-19']);
  });

  it('lists a job’s whole schedule in one query, open items first, soonest first', async () => {
    const id = await add('Acme');
    await addActivity(db, id, item('2026-12-18', { kind: 'deadline' }));
    await addActivity(db, id, item('2026-12-12'));
    await addActivity(db, id, item('2026-12-15', { kind: 'interview', time: '10:00' }));
    const [done] = await listJobActivities(db, id);
    await completeActivity(db, done.id);
    queries.length = 0;

    const items = await listJobActivities(db, id);
    expect(queries).toHaveLength(1);
    expect(items.map((a) => [a.kind, a.day, !!a.completedAt])).toEqual([
      ['interview', '2026-12-15', false],
      ['deadline', '2026-12-18', false],
      ['follow-up', '2026-12-12', true],
    ]);
  });

  it('never touches the job’s status, whatever the owner schedules', async () => {
    const id = await add('Acme');
    await addActivity(db, id, item('2026-12-12'));
    const before = await db.$count(schema.statusEvents);
    const [added] = await listJobActivities(db, id);
    await completeActivity(db, added.id);
    await reopenActivity(db, added.id);
    await updateActivity(db, added.id, item('2026-12-14'));
    await deleteActivity(db, added.id);

    expect((await getJob(db, id))!.job.status).toBe('applied');
    expect(await db.$count(schema.statusEvents)).toBe(before);
  });

  it('takes an item off Today when it is done, and back when reopened', async () => {
    const id = await add('Acme');
    await addActivity(db, id, item('2026-12-12'));
    const [added] = await listJobActivities(db, id);
    await completeActivity(db, added.id);
    expect(await dueActivities(db, now)).toEqual([]);
    // Completing twice changes nothing.
    expect(await completeActivity(db, added.id)).toBe(false);
    await reopenActivity(db, added.id);
    expect(await dueActivities(db, now)).toHaveLength(1);
  });

  it('moves an item to the day the owner entered, and takes it off Today when that day is far off', async () => {
    const id = await add('Acme');
    await addActivity(db, id, item('2026-12-12'));
    const [added] = await listJobActivities(db, id);
    await updateActivity(db, added.id, { kind: 'follow-up', day: '2027-01-20', time: null, notes: 'Later' });
    expect(await dueActivities(db, now)).toEqual([]);
    await updateActivity(db, added.id, { kind: 'deadline', day: '2026-12-14', time: null, notes: 'Sooner' });
    const [moved] = await listJobActivities(db, id);
    expect(moved).toMatchObject({ kind: 'deadline', day: '2026-12-14', notes: 'Sooner' });
    expect(await dueActivities(db, now)).toHaveLength(1);
  });

  it('refuses to schedule around a job that is gone, and leaves its items alone', async () => {
    const id = await add('Acme');
    await addActivity(db, id, item('2026-12-12'));
    const [added] = await listJobActivities(db, id);
    await deleteJob(db, id);

    expect(await addActivity(db, id, item('2026-12-14'))).toBe(false);
    expect(await updateActivity(db, added.id, item('2026-12-14'))).toBe(false);
    expect(await completeActivity(db, added.id)).toBe(false);
    expect(await reopenActivity(db, added.id)).toBe(false);
    // Today shows nothing of it; the row itself is left for the day the job comes back.
    expect(await dueActivities(db, now)).toEqual([]);
    expect(await listJobActivities(db, id)).toHaveLength(1);
    // Deleting the item is still the owner's call.
    await deleteActivity(db, added.id);
    expect(await listJobActivities(db, id)).toEqual([]);
  });

  it('an interview needs a time of day; the other kinds are date-only', () => {
    expect(checkKindTime({ kind: 'interview', time: null })).toBe('An interview needs a time of day.');
    expect(checkKindTime({ kind: 'interview', time: '14:30' })).toBeNull();
    expect(checkKindTime({ kind: 'follow-up', time: '09:00' })).toMatch(/date-only/);
    expect(checkKindTime({ kind: 'deadline', time: null })).toBeNull();
  });

  it('rejects days and times that are not real', () => {
    const input = (over: Record<string, unknown>) => activityInput.safeParse({
      kind: 'follow-up', day: '2026-12-12', time: null, notes: '', ...over,
    });
    expect(input({ day: '2026-02-30' }).success).toBe(false);
    expect(input({ day: '12-12-2026' }).success).toBe(false);
    expect(input({ time: '24:00' }).success).toBe(false);
    expect(input({ time: '9:30' }).success).toBe(false);
    expect(input({ day: '2026-12-12', time: '09:30', kind: 'interview' }).success).toBe(true);
  });

  it('migrates the due and per-job indexes', async () => {
    const indexes = await db.select({ definition: sql<string>`indexdef` })
      .from(sql`pg_indexes`)
      .where(sql`tablename = 'job_activities'`);

    expect(indexes.map(({ definition }) => definition)).toEqual(expect.arrayContaining([
      expect.stringMatching(/job_activities_due.*\(day\).*WHERE.*completed_at IS NULL/),
      expect.stringMatching(/job_activities_job.*\(job_id\)$/),
    ]));
  });
});

describe('saved posting text and contacts', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  /** The panel's value, parsed the way the action parses it. */
  const reference = (over: Partial<JobReference> = {}): JobReference => {
    const parsed = parseJobReference({
      description: 'We are hiring a senior engineer.',
      contacts: [{ name: 'Anna Weber', role: 'Recruiter', email: 'anna@example.de' }],
      ...over,
    });
    if (!parsed.ok) throw new Error('The test value did not parse.');
    return parsed.value;
  };
  /** One job as it appears in an export or backup file. */
  const fileJob = (over: Record<string, unknown> = {}) => ({
    id: 'file-job', company: 'Acme', title: 'Developer', location: '', url: '', urlKey: '', source: '',
    status: 'applied' as const, notes: '', appliedAt: 1, createdAt: 1, updatedAt: 1,
    history: [{ status: 'applied' as const, at: 1 }], ...over,
  });
  const file = (jobs: object[]) => backupJobs.parse(jobs);

  it('saves what the panel sends, reads it back in one narrow query, and clears back to nothing', async () => {
    const id = await add('Acme');
    expect(await saveJobReference(db, id, reference())).toBe(true);
    queries.length = 0;

    expect(await readJobReference(db, id)).toEqual(reference());
    expect(queries).toHaveLength(1);
    // Only what the panel draws; the row's bookkeeping stays out.
    expect(queries[0]).not.toMatch(/updated_at|created_at/);

    // Clearing both halves is a save too, and it leaves no empty row behind.
    expect(await saveJobReference(db, id, reference({ description: '', contacts: [] }))).toBe(true);
    expect(await readJobReference(db, id)).toBeNull();
    expect(await db.$count(schema.jobReferences)).toBe(0);
  });

  it('refuses to save behind a job the owner deleted, and keeps what was saved before', async () => {
    const id = await add('Acme');
    await saveJobReference(db, id, reference());
    await deleteJob(db, id);

    expect(await saveJobReference(db, id, reference({ description: 'Too late' }))).toBe(false);
    // The earlier value waits for the day the job comes back, like the schedule does.
    expect(await readJobReference(db, id)).toEqual(reference());
  });

  it('announces each save to open pages', async ({ onTestFinished }) => {
    const heard: string[] = [];
    const stop = await db.$client.listen('jobfill_changed', () => heard.push('changed'));
    onTestFinished(() => stop());
    const id = await add('Acme');

    await saveJobReference(db, id, reference());
    await vi.waitFor(() => expect(heard.length).toBeGreaterThanOrEqual(1));
  });

  it('never reaches the extension sync, whatever the owner saves', async () => {
    const id = await add('Acme');
    const cursor = (await pullChanges(db, 0)).cursor;
    await saveJobReference(db, id, reference());
    await saveJobReference(db, id, reference({ description: '', contacts: [] }));
    expect((await pullChanges(db, cursor)).changes).toEqual([]);
  });

  it('exports posting details and the schedule with each job, and the import takes them back', async () => {
    const kept = (await addJob(db, { ...blank, company: 'Acme', title: 'Dev', url: 'https://acme.io/jobs/1' }, 'applied')).id;
    await saveJobReference(db, kept, reference());
    await addActivity(db, kept, { kind: 'follow-up', day: '2026-12-14', time: null, notes: 'Ask for feedback' });
    await addActivity(db, kept, { kind: 'interview', day: '2026-12-15', time: '10:00', notes: '' });
    const [first] = await listJobActivities(db, kept);
    await completeActivity(db, first.id);
    // A deleted job takes neither its details nor its schedule into the file.
    const gone = await add('Gone Co');
    await saveJobReference(db, gone, reference({ description: 'Private posting' }));
    await addActivity(db, gone, { kind: 'deadline', day: '2026-12-13', time: null, notes: '' });
    await deleteJob(db, gone);
    queries.length = 0;

    const exported = await exportJobs(db);
    expect(queries.filter((query) => /^select/i.test(query))).toHaveLength(4);
    expect(exported).toHaveLength(1);
    expect(exported[0]).toMatchObject({
      id: kept,
      reference: reference(),
      activities: [
        expect.objectContaining({ kind: 'follow-up', day: '2026-12-14', completedAt: expect.any(Number) }),
        { kind: 'interview', day: '2026-12-15', time: '10:00', notes: '', completedAt: null },
      ],
    });
    expect(JSON.stringify(exported)).not.toMatch(/Private posting|Gone Co|deadline/);

    const json = JSON.parse(exportJson(exported, now));
    expect(json).toMatchObject({ format: 'jobfill-jobs', version: 2 });
    await db.delete(schema.statusEvents);
    await db.delete(schema.jobs);
    expect(await importJobs(db, file(json.applications))).toEqual({ added: 1, skipped: 0, filled: 0 });
    expect(await readJobReference(db, kept)).toEqual(reference());
    expect((await listJobActivities(db, kept)).map((a) => [a.kind, a.day, !!a.completedAt])).toEqual([
      ['interview', '2026-12-15', false],
      ['follow-up', '2026-12-14', true],
    ]);
    // Re-exporting what the import stored reproduces the same file.
    expect(await exportJobs(db)).toEqual(exported);
  });

  it('keeps a version 1 file importable, with no details or schedule in it', async () => {
    expect(await importJobs(db, file([fileJob({ company: 'Old Co' })]))).toEqual({ added: 1, skipped: 0, filled: 0 });
    expect(await readJobReference(db, 'file-job')).toBeNull();
    expect(await listJobActivities(db, 'file-job')).toEqual([]);
  });

  it('refuses a file whose schedule breaks the kind and time rule, before anything is written', () => {
    // The same two mistakes the add form refuses, refused by the same rule.
    const noTime = backupJobs.safeParse([{
      ...fileJob(),
      activities: [{ kind: 'interview', day: '2026-12-15', time: null, notes: '' }],
    }]);
    expect(noTime.success).toBe(false);
    if (!noTime.success) expect(noTime.error.issues[0].message).toBe('An interview needs a time of day.');

    const withTime = backupJobs.safeParse([{
      ...fileJob(),
      activities: [{ kind: 'follow-up', day: '2026-12-14', time: '09:00', notes: '' }],
    }]);
    expect(withTime.success).toBe(false);
    if (!withTime.success) expect(withTime.error.issues[0].message).toBe('Follow-up is date-only, so leave the time empty.');

    // One bad item refuses the whole file, good jobs in it included, so no part is written.
    const mixed = backupJobs.safeParse([
      fileJob({ id: 'good-job', company: 'Good Co' }),
      { ...fileJob({ id: 'bad-job' }), activities: [{ kind: 'interview', day: '2026-12-15', time: null, notes: '' }] },
    ]);
    expect(mixed.success).toBe(false);
  });

  it('keeps an imported item open when the file leaves it open', async () => {
    expect(await importJobs(db, file([{
      ...fileJob(),
      activities: [
        { kind: 'follow-up', day: '2026-12-14', time: null, notes: '', completedAt: 5 },
        { kind: 'interview', day: '2026-12-15', time: '10:00', notes: '', completedAt: null },
        { kind: 'deadline', day: '2026-12-16', time: null, notes: '' },
      ],
    }]))).toEqual({ added: 1, skipped: 0, filled: 0 });
    // A done item keeps its moment; an open one stays null, said so or left out entirely.
    expect((await listJobActivities(db, 'file-job')).map((a) => [a.kind, a.completedAt?.getTime() ?? null])).toEqual([
      ['interview', null],
      ['deadline', null],
      ['follow-up', 5],
    ]);
  });

  it('importing the same file twice changes nothing the second time', async () => {
    const withDetails = file([{
      ...fileJob(),
      reference: reference(),
      activities: [{ kind: 'follow-up', day: '2026-12-14', time: null, notes: 'Ask for feedback', completedAt: 5 }],
    }]);
    expect(await importJobs(db, withDetails)).toEqual({ added: 1, skipped: 0, filled: 0 });

    // The owner edits both halves after the first import; the file's copies are now older.
    await saveJobReference(db, 'file-job', reference({ description: 'Edited here.' }));
    await addActivity(db, 'file-job', { kind: 'deadline', day: '2026-12-13', time: null, notes: '' });

    expect(await importJobs(db, withDetails)).toEqual({ added: 0, skipped: 1, filled: 0 });
    expect(await readJobReference(db, 'file-job')).toEqual(reference({ description: 'Edited here.' }));
    expect((await listJobActivities(db, 'file-job')).map((a) => [a.kind, a.day, !!a.completedAt])).toEqual([
      ['deadline', '2026-12-13', false],
      ['follow-up', '2026-12-14', true],
    ]);
  });

  it('brings a backup job’s details and schedule to the live job it lands on, without overwriting', async () => {
    const twin = (await addJob(db, { ...blank, company: 'Other name', url: 'https://twin.example/jobs/1' }, 'applied')).id;
    await addActivity(db, twin, { kind: 'follow-up', day: '2026-12-12', time: null, notes: 'Nudge' });
    const backup = file([{
      ...fileJob({ company: 'Different Co', url: 'https://twin.example/jobs/1' }),
      reference: reference(),
      activities: [
        { kind: 'follow-up', day: '2026-12-12', time: null, notes: 'Nudge' },
        { kind: 'interview', day: '2026-12-16', time: '14:30', notes: 'Panel' },
      ],
    }]);

    expect(await importJobs(db, backup)).toEqual({ added: 0, skipped: 1, filled: 1 });
    expect(await readJobReference(db, twin)).toEqual(reference());
    // The identical item did not double; the new one arrived.
    expect((await listJobActivities(db, twin)).map((a) => [a.kind, a.day, a.notes])).toEqual([
      ['follow-up', '2026-12-12', 'Nudge'],
      ['interview', '2026-12-16', 'Panel'],
    ]);
    // Re-importing still changes nothing.
    expect(await importJobs(db, backup)).toEqual({ added: 0, skipped: 1, filled: 0 });
  });

  it('gives a job already here nothing when its row in the file is empty, and skips deleted jobs', async () => {
    const twin = (await addJob(db, { ...blank, company: 'Twin Co', url: 'https://twin.example/jobs/2' }, 'applied')).id;
    const gone = await add('Gone Co');
    await deleteJob(db, gone);

    expect(await importJobs(db, file([
      fileJob({ company: 'Twin Co', url: 'https://twin.example/jobs/2' }),
      fileJob({ id: gone, company: 'Gone Co', reference: reference({ description: 'Not back' }), activities: [{ kind: 'follow-up', day: '2026-12-14', time: null, notes: '' }] }),
    ]))).toEqual({ added: 0, skipped: 2, filled: 0 });
    expect(await readJobReference(db, twin)).toBeNull();
    expect(await readJobReference(db, gone)).toBeNull();
    expect(await listJobActivities(db, gone)).toEqual([]);
  });

  it('stores no empty reference row, on a new job or one already here', async () => {
    // The value parses but holds nothing: whitespace for text, a contact row nobody typed.
    const empty = reference({ description: '   ', contacts: [{ name: '', role: '', email: '' }] });
    const twin = (await addJob(db, { ...blank, company: 'Twin Co', url: 'https://twin.example/jobs/3' }, 'applied')).id;

    expect(await importJobs(db, file([
      fileJob({ id: 'empty-new', company: 'Empty Co', reference: empty }),
      fileJob({ id: 'file-twin', company: 'Other name', url: 'https://twin.example/jobs/3', reference: empty }),
    ]))).toEqual({ added: 1, skipped: 1, filled: 0 });
    expect(await db.$count(schema.jobReferences)).toBe(0);
    expect(await readJobReference(db, 'empty-new')).toBeNull();
    expect(await readJobReference(db, twin)).toBeNull();

    // The empty value never claimed the row, so a later file with something to say fills in.
    expect(await importJobs(db, file([
      fileJob({ id: 'file-twin', company: 'Other name', url: 'https://twin.example/jobs/3', reference: reference() }),
    ]))).toEqual({ added: 0, skipped: 1, filled: 1 });
    expect(await readJobReference(db, twin)).toEqual(reference());
  });

  it('imports details and a schedule without sending them to the extension sync', async () => {
    await importJobs(db, file([{
      ...fileJob(),
      reference: reference(),
      activities: [{ kind: 'interview', day: '2026-12-15', time: '10:00', notes: '', completedAt: 7 }],
    }]));
    const pulled = await pullChanges(db, 0);
    expect(pulled.changes).toEqual([expect.objectContaining({ kind: 'upsert', job: expect.objectContaining({ id: 'file-job' }) })]);
    // The change carries the job the extension knows, and nothing only the web app keeps.
    expect(JSON.stringify(pulled)).not.toMatch(/reference|activities|anna@example\.de|Anna Weber/);
  });
});

describe('recovery and duplicates', () => {
  const posting: Application = {
    id: 'recovery-job', company: 'Acme', title: 'Developer', location: '', url: 'https://example.com/jobs/1',
    urlKey: '', source: '', status: 'applied', notes: '', appliedAt: 20, createdAt: 10, updatedAt: 20,
    history: [{ status: 'saved', at: 10 }, { status: 'applied', at: 20 }],
  };

  it('moves a deleted job to Trash and off every live list, keeping what it was', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const kept = await add('Kept Co');
    const gone = await add('Gone Co');
    await addActivity(db, gone, { kind: 'follow-up', day: '2026-12-12', time: null, notes: '' });
    await deleteJob(db, gone);

    expect(await listJobs(db)).toEqual([expect.objectContaining({ id: kept })]);
    expect((await listJobCards(db)).map((job) => job.id)).toEqual([kept]);
    // Today's schedule leaves the job out with the board.
    expect(await dueActivities(db, now)).toEqual([]);
    expect(await trashCount(db)).toBe(1);

    queries.length = 0;
    const [trashed] = await listTrash(db);
    expect(trashed).toMatchObject({ id: gone, company: 'Gone Co', title: 'Developer', status: 'applied' });
    expect(trashed.deletedAt).toBeInstanceOf(Date);
    expect(queries).toHaveLength(1);
    // Only what Trash draws: the deleted day and the job's name. The link only filters a marker.
    const selected = queries[0].slice(0, queries[0].indexOf(' from '));
    expect(selected).not.toMatch(/notes|location|url|revision/);
  });

  it('brings a trashed job back, and purges it to a tombstone it cannot come back from', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const id = (await addJob(db, {
      ...blank, company: 'Back Co', title: 'Developer', url: 'https://back.example/jobs/1',
    }, 'applied', now)).id;
    await setStatus(db, id, 'offer');
    await deleteJob(db, id);

    expect(await restoreJobs(db, [id])).toEqual({ restored: [id] });
    expect((await getJob(db, id))!.job.status).toBe('offer');
    expect(await trashCount(db)).toBe(0);
    expect(await purgeJob(db, id)).toBe(false);

    const cursor = (await pullChanges(db, 0)).cursor;
    await deleteJob(db, id);
    await addActivity(db, id, { kind: 'deadline', day: '2026-12-18', time: null, notes: '' });
    await db.insert(schema.jobAliases).values([{ id: 'alias-back', jobId: id }, { id: 'alias-back-2', jobId: id }]);
    await db.insert(schema.emails).values({
      id: 'purged-mail', jobId: id, from: '', subject: 'Hi', excerpt: '', receivedAt: new Date('2026-12-01'),
      kind: 'received', phrase: '', state: 'accepted',
    });
    expect((await pullChanges(db, cursor)).changes).toContainEqual({ kind: 'delete', id });

    expect(await purgeJob(db, id)).toBe(true);
    const [row] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, id));
    // The tombstone stays, blank, so anything still holding the job lands on it instead of a new row.
    expect(row).toMatchObject({
      company: '', title: '', url: '', urlKey: '', notes: '', status: 'saved', appliedAt: null,
    });
    expect(row!.deletedAt).toBeInstanceOf(Date);
    expect(await db.$count(schema.statusEvents)).toBe(0);
    expect(await db.$count(schema.supersededStatusEvents)).toBe(0);
    expect(await db.$count(schema.jobActivities)).toBe(0);
    // Mail outlives the job, without a link to it; aliases still point at the marker.
    expect((await db.select().from(schema.emails))[0]!.jobId).toBeNull();
    expect((await db.select().from(schema.jobAliases)).map((alias) => alias.id).sort()).toEqual(['alias-back', 'alias-back-2']);
    expect(await listJobs(db)).toEqual([]);
    expect(await trashCount(db)).toBe(0);

    // A device that never pulled the delete pushes the job: the marker keeps it gone.
    await mutateJob(db, {
      kind: 'upsert',
      job: { ...posting, id, company: 'Back Co', title: 'Developer', appliedAt: 20, createdAt: 10, updatedAt: now.getTime() - 1_000 },
    });
    // The same through an alias, and an old backup import.
    await mutateJob(db, { kind: 'upsert', job: { ...posting, id: 'alias-back', updatedAt: now.getTime() - 1_000 } });
    expect(await listJobs(db)).toEqual([]);
    expect(await importJobs(db, backupJobs.parse([{
      ...posting, id, company: 'Back Co', title: 'Developer', appliedAt: 20, createdAt: 10, updatedAt: now.getTime() - 1_000,
    }]))).toEqual({ added: 0, skipped: 1, filled: 0 });
    expect(await listJobs(db)).toEqual([]);
    expect(await purgeJob(db, id)).toBe(false);
  });

  it('empties Trash without losing the tombstones', async () => {
    const [a, b] = [await add('Empty One'), await add('Empty Two')];
    await deleteJob(db, a);
    await deleteJob(db, b);
    expect(await emptyTrash(db)).toBe(2);
    expect(await trashCount(db)).toBe(0);
    expect(await listTrash(db)).toEqual([]);
    expect(await listJobs(db)).toEqual([]);
    expect(await emptyTrash(db)).toBe(0);
    const rows = await db.select().from(schema.jobs);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.deletedAt && !row.company && !row.title && !row.url)).toBe(true);
  });

  it('keeps blank sync tombstones out of Trash and out of restore', async () => {
    await mutateJob(db, { kind: 'delete', id: 'never-seen', updatedAt: 1_000 });
    expect(await trashCount(db)).toBe(0);
    expect(await listTrash(db)).toEqual([]);
    expect(await restoreJobs(db, ['never-seen'])).toEqual({ restored: [] });
    expect(await listJobs(db)).toEqual([]);
  });

  it('migrates the Trash index', async () => {
    const indexes = await db.select({ definition: sql<string>`indexdef` })
      .from(sql`pg_indexes`)
      .where(sql`tablename = 'jobs' AND indexname = 'jobs_trash'`);

    expect(indexes.map(({ definition }) => definition)).toEqual([
      expect.stringMatching(/jobs_trash.*\(deleted_at\).*WHERE.*deleted_at IS NOT NULL/),
    ]);
  });

  it('offers undo only for the latest change, and takes back its timeline entry', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const id = (await addJob(db, {
      ...blank, company: 'Kake', appliedAt: new Date('2026-12-01T09:00:00Z'),
    }, 'applied', now)).id;
    await setStatus(db, id, 'interviewing', new Date('2026-12-05T09:00:00Z'));

    const before = (await getJob(db, id))!;
    expect(latestStatusChange(before.job, before.events)).toMatchObject({ from: 'applied', to: 'interviewing' });
    expect(await undoStatusChange(db, id, 'interviewing')).toBe('applied');
    const after = (await getJob(db, id))!;
    expect(after.job).toMatchObject({ status: 'applied', appliedAt: new Date('2026-12-01T09:00:00Z') });
    expect(after.events).toEqual([expect.objectContaining({ status: 'applied' })]);
    // One undo per change: nothing older is offered, and a second undo is refused.
    expect(latestStatusChange(after.job, after.events)).toBeUndefined();
    expect(after.undo).toBeUndefined();
    expect(await undoStatusChange(db, id, 'applied')).toBeNull();
    expect((await getJob(db, id))!.undo).toBeUndefined();

    await setStatus(db, id, 'offer', new Date('2026-12-06T09:00:00Z'));
    await setStatus(db, id, 'rejected', new Date('2026-12-07T09:00:00Z'));
    const latest = (await getJob(db, id))!;
    expect(latestStatusChange(latest.job, latest.events)).toMatchObject({ from: 'offer', to: 'rejected' });
    expect(await undoStatusChange(db, id, 'interviewing')).toBeNull();
    expect(await undoStatusChange(db, id, 'rejected')).toBe('offer');
    expect((await getJob(db, id))!.events.map((event) => event.status)).toEqual(['applied', 'offer']);
    // That undo is spent too.
    expect((await getJob(db, id))!.undo).toBeUndefined();
    expect(await undoStatusChange(db, id, 'offer')).toBeNull();
  });

  it('keeps a date sent when undo goes back to a sent status', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const appliedAt = new Date('2026-12-03T09:00:00Z');
    const id = (await addJob(db, { ...blank, company: 'Sent Co', appliedAt }, 'applied', now)).id;
    await setStatus(db, id, 'interviewing', new Date('2026-12-05T09:00:00Z'));
    // A job from an older version can have lost the date; the applied event still knows it.
    await db.update(schema.jobs).set({ appliedAt: null }).where(eq(schema.jobs.id, id));

    expect(await undoStatusChange(db, id, 'interviewing')).toBe('applied');
    const after = (await getJob(db, id))!;
    expect(after.job.status).toBe('applied');
    expect(after.job.appliedAt).toEqual(appliedAt);
  });

  it('does not block the whole day when an applied change is undone', async () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const first = new Date('2026-12-03T09:00:00Z');
    const again = new Date('2026-12-03T15:00:00Z');
    const id = (await addJob(db, { ...blank, company: 'Same Day' }, 'saved', now)).id;
    await setStatus(db, id, 'applied', first);
    expect(await undoStatusChange(db, id, 'applied')).toBe('saved');

    // The device applies again on the same day, at another time: its own date must be kept.
    const [live] = await db.select({ updatedAt: schema.jobs.updatedAt }).from(schema.jobs).where(eq(schema.jobs.id, id));
    await mutateJob(db, {
      kind: 'upsert',
      job: {
        ...posting, id, company: 'Same Day', status: 'applied', appliedAt: again.getTime(),
        createdAt: first.getTime(), updatedAt: live!.updatedAt.getTime() + 60_000,
        history: [{ status: 'saved', at: first.getTime() - 1_000 }, { status: 'applied', at: again.getTime() }],
      },
    });
    const after = (await getJob(db, id))!;
    expect(after.job).toMatchObject({ status: 'applied', appliedAt: again });
  });

  it('clears the date sent when undo goes back to a job not sent yet', async () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const id = (await addJob(db, { ...blank, company: 'Clear Co' }, 'saved', now)).id;
    await setStatus(db, id, 'applied', new Date('2026-12-03T09:00:00Z'));
    expect((await getJob(db, id))!.job.appliedAt).toEqual(new Date('2026-12-03T09:00:00Z'));

    expect(await undoStatusChange(db, id, 'applied')).toBe('saved');
    expect((await getJob(db, id))!.job.appliedAt).toBeNull();
  });

  it('leaves the status and its timeline entry untouched when an undo cannot be written', async () => {
    const now = new Date('2026-12-12T10:00:00Z');
    const id = (await addJob(db, {
      ...blank, company: 'Kake', appliedAt: new Date('2026-12-01T09:00:00Z'),
    }, 'applied', now)).id;
    await setStatus(db, id, 'interviewing', new Date('2026-12-05T09:00:00Z'));
    // The job goes back to Applied; this makes that write fail.
    await db.execute(sql`alter table jobs add constraint undo_block check (status <> 'applied')`);

    await expect(undoStatusChange(db, id, 'interviewing')).rejects.toThrow();
    const after = (await getJob(db, id))!;
    expect(after.job.status).toBe('interviewing');
    expect(after.events.map((event) => event.status)).toEqual(['applied', 'interviewing']);
    // Nothing was remembered about a moment the server still has.
    expect(await db.select().from(schema.supersededStatusEvents)).toEqual([]);
  });

  it('takes an extension undo back through its explicit marker, status and event together', async () => {
    const appliedAt = Date.parse('2026-12-01T09:00:00Z');
    const changedAt = Date.parse('2026-12-05T09:00:00Z');
    const started: Application = {
      ...posting, id: 'undo-job', status: 'applied', appliedAt, createdAt: appliedAt, updatedAt: changedAt,
      history: [{ status: 'applied', at: appliedAt }],
    };
    await mutateJob(db, { kind: 'upsert', job: started });
    await mutateJob(db, {
      kind: 'upsert',
      job: { ...started, status: 'interviewing', history: [...started.history, { status: 'interviewing', at: changedAt }] },
    });
    expect((await getJob(db, 'undo-job'))!.events).toHaveLength(2);

    // The marker names exactly the change the extension took back.
    await mutateJob(db, {
      kind: 'upsert',
      job: { ...started, updatedAt: changedAt + 1, undid: { status: 'interviewing', at: changedAt } },
    });
    const after = (await getJob(db, 'undo-job'))!;
    expect(after.job.status).toBe('applied');
    expect(after.events).toEqual([expect.objectContaining({ status: 'applied', at: new Date(appliedAt) })]);
    expect(await db.select().from(schema.supersededStatusEvents)).toMatchObject([
      { jobId: 'undo-job', status: 'interviewing', at: new Date(changedAt), reason: 'undone' },
    ]);
  });

  it('stale device edit after a web/Gmail status change keeps the event', async () => {
    const appliedAt = new Date('2026-12-01T09:00:00Z');
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt }, 'applied')).id;
    await setStatus(db, id, 'interviewing', new Date('2026-12-05T09:00:00Z'));
    const [server] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, id));

    // The device has not pulled; its whole history is the strict prefix before the web change.
    await mutateJob(db, {
      kind: 'upsert',
      job: {
        ...posting, id, company: 'Kake', status: 'applied', appliedAt: appliedAt.getTime(),
        createdAt: server!.createdAt.getTime(), updatedAt: server!.updatedAt.getTime() + 1,
        history: [{ status: 'applied', at: appliedAt.getTime() }],
      },
    });
    const after = (await getJob(db, id))!;
    expect(after.events).toContainEqual(expect.objectContaining({ status: 'interviewing', at: new Date('2026-12-05T09:00:00Z') }));
  });

  it('keeps every server event when an upsert history is a strict prefix of it', async () => {
    const history = [
      { status: 'saved' as const, at: Date.parse('2026-12-01T09:00:00Z') },
      { status: 'applied' as const, at: Date.parse('2026-12-02T09:00:00Z') },
      { status: 'interviewing' as const, at: Date.parse('2026-12-03T09:00:00Z') },
      { status: 'offer' as const, at: Date.parse('2026-12-04T09:00:00Z') },
    ];
    for (let length = 1; length < history.length; length++) {
      const id = `prefix-${length}`;
      const base: Application = {
        ...posting, id, company: `Prefix ${length}`, title: `Role ${length}`, url: '', urlKey: '',
        status: 'offer', appliedAt: history[1].at,
        createdAt: history[0].at, updatedAt: history.at(-1)!.at, history,
      };
      await mutateJob(db, { kind: 'upsert', job: base });
      const prefix = history.slice(0, length);
      await mutateJob(db, {
        kind: 'upsert',
        job: {
          ...base,
          status: prefix.at(-1)!.status,
          updatedAt: base.updatedAt + 1_000,
          history: prefix,
        },
      });
      const events = (await getJob(db, id))!.events;
      for (const event of history) {
        expect(events).toContainEqual(expect.objectContaining({ status: event.status, at: new Date(event.at) }));
      }
    }
  });

  it('ignores a marker that is not the newest event, and one on a losing push', async () => {
    const at = (day: number) => Date.parse(`2026-12-0${day}T09:00:00Z`);
    const history = [
      { status: 'applied' as const, at: at(1) },
      { status: 'interviewing' as const, at: at(2) },
      { status: 'offer' as const, at: at(3) },
    ];
    const base: Application = {
      ...posting, id: 'stale-marker', status: 'offer', appliedAt: at(1),
      createdAt: at(1), updatedAt: at(3), history,
    };
    await mutateJob(db, { kind: 'upsert', job: base });

    // A marker for a change that is no longer the newest deletes nothing; the newer offer stays.
    await mutateJob(db, {
      kind: 'upsert',
      job: {
        ...base, status: 'applied', updatedAt: at(3) + 1_000,
        history: [{ status: 'applied', at: at(1) }],
        undid: { status: 'interviewing', at: at(2) },
      },
    });
    let events = (await getJob(db, 'stale-marker'))!.events;
    expect(events).toContainEqual(expect.objectContaining({ status: 'offer', at: new Date(at(3)) }));
    expect(events).toContainEqual(expect.objectContaining({ status: 'interviewing', at: new Date(at(2)) }));

    // A valid marker on a push that loses last-write-wins deletes nothing either.
    await mutateJob(db, { kind: 'upsert', job: { ...base, updatedAt: Date.now() + 60_000 } });
    await mutateJob(db, {
      kind: 'upsert',
      job: {
        ...base, status: 'applied', updatedAt: at(1) + 1,
        history: [{ status: 'applied', at: at(1) }],
        undid: { status: 'offer', at: at(3) },
      },
    });
    events = (await getJob(db, 'stale-marker'))!.events;
    expect(events).toContainEqual(expect.objectContaining({ status: 'offer', at: new Date(at(3)) }));
  });

  it('lets only one of two racing undo pushes take the event back', async () => {
    const appliedAt = Date.parse('2026-12-01T09:00:00Z');
    const changedAt = Date.parse('2026-12-05T09:00:00Z');
    const started: Application = {
      ...posting, id: 'racing-undo', status: 'applied', appliedAt, createdAt: appliedAt, updatedAt: changedAt,
      history: [{ status: 'applied', at: appliedAt }],
    };
    await mutateJob(db, { kind: 'upsert', job: started });
    await mutateJob(db, {
      kind: 'upsert',
      job: { ...started, status: 'interviewing', history: [...started.history, { status: 'interviewing', at: changedAt }] },
    });

    const undo = (updatedAt: number) => mutateJob(db, {
      kind: 'upsert',
      job: { ...started, updatedAt, undid: { status: 'interviewing', at: changedAt } },
    });
    const [a, b] = await Promise.all([undo(changedAt + 1), undo(changedAt + 2)]);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    const after = (await getJob(db, 'racing-undo'))!;
    expect(after.events.filter((event) => event.status === 'interviewing')).toEqual([]);
    expect(after.events).toEqual([expect.objectContaining({ status: 'applied' })]);
    expect(await db.select().from(schema.supersededStatusEvents)).toHaveLength(1);
  });

  it('pulls a web undo to the other surface with the status and history reverted', async () => {
    const appliedAt = Date.parse('2026-12-01T09:00:00Z');
    const changedAt = Date.parse('2026-12-05T09:00:00Z');
    await mutateJob(db, {
      kind: 'upsert',
      job: {
        ...posting, id: 'pull-undo', status: 'interviewing', appliedAt, createdAt: appliedAt, updatedAt: changedAt,
        history: [{ status: 'applied', at: appliedAt }, { status: 'interviewing', at: changedAt }],
      },
    });
    const cursor = (await pullChanges(db, 0)).cursor;

    expect(await undoStatusChange(db, 'pull-undo', 'interviewing')).toBe('applied');
    const [change] = (await pullChanges(db, cursor)).changes;
    expect(change).toMatchObject({
      kind: 'upsert',
      job: { id: 'pull-undo', status: 'applied', history: [{ status: 'applied', at: appliedAt }] },
    });
  });

  it('finds only the same company and role, normalised, among live jobs', async () => {
    const hit = await add('Müller GmbH', 'Senior Engineer');
    await add('Müller GmbH', 'Data Analyst');
    await add('Acme', 'Senior Engineer');
    await add('Other Co', 'Developer');
    queries.length = 0;

    const found = await similarJobs(db, 'müller gmbh', 'Senior   Engineer');
    expect(found.map((job) => job.id)).toEqual([hit]);
    expect(queries).toHaveLength(1);

    // A deleted job is not a job to warn about, and half a name never matches.
    await deleteJob(db, hit);
    expect(await similarJobs(db, 'Müller GmbH', 'Senior Engineer')).toEqual([]);
    expect(await similarJobs(db, 'Müller GmbH', '')).toEqual([]);
    expect(await similarJobs(db, '', 'Senior Engineer')).toEqual([]);
  });

  it('keeps a second application at the same company and role when the owner continues anyway', async () => {
    const first = await add('Kake', 'Developer');
    expect(await addJob(db, { ...blank, company: 'Kake', title: 'Developer' }, 'applied'))
      .toEqual({ id: first, existed: true });

    const second = await addJob(db, { ...blank, company: 'Kake', title: 'Developer' }, 'applied', new Date(), true);
    expect(second).toMatchObject({ existed: false });
    expect(second.id).not.toBe(first);
    expect(await listJobs(db)).toHaveLength(2);

    // The same posting is still one job, whatever the owner presses.
    await addJob(db, { ...blank, company: 'Linked', url: 'https://kake.example/jobs/1' }, 'applied');
    expect(await addJob(db, { ...blank, company: 'Linked again', url: 'https://kake.example/jobs/1' }, 'applied', new Date(), true))
      .toMatchObject({ existed: true });
  });

  it('restores ignored mail once, filing it under a job already on the board', async () => {
    const existing = await add('Initech', 'Developer');
    const at = new Date('2026-12-01T09:00:00Z');
    const letter = {
      from: rejection.from, subject: rejection.subject, excerpt: '', receivedAt: at,
      kind: 'received' as const, phrase: '', state: 'ignored' as const, jobId: null,
    };
    await db.insert(schema.emails).values([
      { ...letter, id: 'ignored-filed', company: 'Initech', role: 'Developer' },
      { ...letter, id: 'ignored-found', company: 'Nowhere', role: 'Developer' },
      { ...letter, id: 'ignored-news', company: '', role: '', kind: 'unsorted', from: 'news@other.de' },
    ]);
    queries.length = 0;
    expect((await ignoredApplications(db)).map((app) => app.company).sort()).toEqual(['Initech', 'Nowhere']);
    expect(queries).toHaveLength(1);

    expect(await restoreIgnoredFound(db, ['ignored-filed', 'ignored-found', 'ignored-news']))
      .toEqual({ restored: 2, filed: 1, advanced: 0 });
    const rows = Object.fromEntries((await db.select().from(schema.emails)).map((email) => [email.id, email]));
    // On the board already: filed there, nothing recreated. Not on the board: waiting in Found again.
    expect(rows['ignored-filed']).toMatchObject({ state: 'accepted', jobId: existing });
    expect(rows['ignored-found']).toMatchObject({ state: 'found', jobId: null });
    expect(rows['ignored-news']).toMatchObject({ state: 'ignored' });
    expect(await listJobs(db)).toHaveLength(1);

    // Running it again changes nothing.
    expect(await restoreIgnoredFound(db, ['ignored-filed', 'ignored-found'])).toEqual({ restored: 0, filed: 0, advanced: 0 });
    expect(await listJobs(db)).toHaveLength(1);
  });

  it('advances the job a restored ignored email points at, and tells open pages', async ({ onTestFinished }) => {
    const id = (await addJob(db, { ...blank, company: 'Initech', title: 'Developer', appliedAt: new Date('2026-12-01T09:00:00Z') }, 'applied')).id;
    const heard: string[] = [];
    const stop = await db.$client.listen('jobfill_changed', () => heard.push('changed'));
    onTestFinished(() => stop());
    await db.insert(schema.emails).values({
      id: 'ignored-advance', from: 'Jobs <jobs@initech.example>', subject: 'Your application', excerpt: '',
      receivedAt: new Date('2026-12-04T09:00:00Z'), kind: 'rejected', phrase: '', company: 'Initech',
      role: 'Developer', state: 'ignored',
    });

    expect(await restoreIgnoredFound(db, ['ignored-advance'])).toEqual({ restored: 1, filed: 1, advanced: 1 });
    expect((await getJob(db, id))!.job.status).toBe('rejected');
    expect((await db.select().from(schema.emails))[0]).toMatchObject({ state: 'accepted', jobId: id });
    await vi.waitFor(() => expect(heard.length).toBeGreaterThanOrEqual(1));
  });
});
