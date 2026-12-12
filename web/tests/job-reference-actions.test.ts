import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { testDatabase } from './fixtures/database';
import { addJob, deleteJob, getJob, listJobs, setStatus } from '@/lib/jobs';
import { dayOf } from '@/lib/dates';
import { parseJobReference } from '@/lib/job-reference';
import { readJobReference } from '@/lib/references';
import * as schema from '@/lib/db/schema';

// The boundaries are mocked (who is signed in, Next's cache); the database and the action are real.
const requireOwner = vi.hoisted(() => vi.fn());
const db = testDatabase();
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireOwner, getAuth: vi.fn(), viewer: vi.fn() }));
vi.mock('@/lib/db', () => ({ get db() { return db; } }));

const actions = await import('@/lib/actions');

const blank = { company: '', title: 'Developer', location: '', url: '', notes: '', appliedAt: null };
const value = (over: Record<string, unknown> = {}) => ({
  description: 'We are hiring.',
  contacts: [{ name: 'Anna Weber', role: 'Recruiter', email: 'anna@example.de' }],
  ...over,
});
const saved = () => parseJobReference(value());

describe('saving posting text and contacts is owner-only and validates what it is sent', () => {
  beforeEach(() => {
    requireOwner.mockReset();
    requireOwner.mockResolvedValue(undefined);
  });

  it('stops a stranger before anything changes', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme' }, 'applied')).id;
    requireOwner.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(actions.saveJobReferenceAction(id, value())).rejects.toThrow('NEXT_REDIRECT');
    expect(await readJobReference(db, id)).toBeNull();
  });

  it('refuses a value the schema refuses, and writes nothing', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme' }, 'applied')).id;
    const rejected = await actions.saveJobReferenceAction(id, value({
      description: 'a'.repeat(20_001),
      contacts: [{ name: '', role: 'A role with no name or email', email: '' }],
    }));
    expect(rejected).toMatchObject({ ok: false });
    if (rejected.ok) return;
    expect(rejected.message).toBeTruthy();
    expect(rejected.issues?.description).toBeTruthy();
    expect(rejected.issues?.['contacts.0']).toBeTruthy();
    expect(await readJobReference(db, id)).toBeNull();
  });

  it('refuses input that is not a value at all, without throwing', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme' }, 'applied')).id;
    for (const bad of [null, 'text', 42, { description: 5 }]) {
      const rejected = await actions.saveJobReferenceAction(id, bad);
      expect(rejected.ok).toBe(false);
    }
    expect(await readJobReference(db, id)).toBeNull();
  });

  it('saves the parsed value, clears it, and says when the job is gone', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme' }, 'applied')).id;
    const parsed = saved();
    if (!parsed.ok) throw new Error('The test value did not parse.');

    const savedOnce = await actions.saveJobReferenceAction(id, value());
    expect(savedOnce).toEqual({ ok: true, value: parsed.value });
    expect(await readJobReference(db, id)).toEqual(parsed.value);

    const cleared = await actions.saveJobReferenceAction(id, { description: '', contacts: [] });
    expect(cleared.ok).toBe(true);
    expect(await readJobReference(db, id)).toBeNull();

    await deleteJob(db, id);
    expect(await actions.saveJobReferenceAction(id, value())).toMatchObject({
      ok: false, message: expect.stringContaining('no longer on your list'),
    });
  });

  it('never touches a job while saving details, so the sync cursor does not move', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme' }, 'applied')).id;
    const [before] = await db.select({ revision: schema.jobs.revision }).from(schema.jobs);
    await actions.saveJobReferenceAction(id, value());
    const [after] = await db.select({ revision: schema.jobs.revision }).from(schema.jobs);
    expect(after.revision).toBe(before.revision);
    expect(await listJobs(db)).toHaveLength(1);
  });
});

describe('saving the job details keeps the exact date sent', () => {
  beforeEach(() => {
    requireOwner.mockReset();
    requireOwner.mockResolvedValue(undefined);
  });

  it('keeps the stored moment and history time when notes save on the same day', async () => {
    const sentAt = new Date('2026-12-11T09:15:00Z');
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: sentAt }, 'applied')).id;
    const form = new FormData();
    form.set('company', 'Kake');
    form.set('title', 'Developer');
    form.set('location', '');
    form.set('url', '');
    form.set('notes', 'Later note');
    form.set('appliedOn', '2026-12-11');

    expect(await actions.saveJobAction(id, null, form)).toEqual({ message: 'Saved.' });
    const { job, events } = (await getJob(db, id))!;
    expect(job.notes).toBe('Later note');
    expect(job.appliedAt).toEqual(sentAt);
    expect(events.find((event) => event.status === 'applied')!.at).toEqual(sentAt);
  });
});

describe('correcting an imported applied date is owner-only', () => {
  beforeEach(() => {
    requireOwner.mockReset();
    requireOwner.mockResolvedValue(undefined);
  });

  it('stops a stranger, then moves only the applied date for the owner', async () => {
    const imported = new Date('2026-12-11T09:00:00Z');
    const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: new Date('2026-09-05') }, 'applied')).id;
    await db.update(schema.jobs).set({ createdAt: imported }).where(eq(schema.jobs.id, id));
    await db.update(schema.statusEvents).set({ at: imported }).where(eq(schema.statusEvents.jobId, id));
    const [before] = await db.select({ revision: schema.jobs.revision }).from(schema.jobs);

    requireOwner.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(actions.correctAppliedDateAction(id)).rejects.toThrow('NEXT_REDIRECT');
    expect((await getJob(db, id))!.events).toEqual([expect.objectContaining({ at: imported })]);

    requireOwner.mockResolvedValue(undefined);
    await actions.correctAppliedDateAction(id);
    expect((await getJob(db, id))!.events).toEqual([
      expect.objectContaining({ status: 'applied', at: new Date('2026-09-05') }),
    ]);
    // The revision moves so the extension pulls the corrected history on its next sync.
    const [after] = await db.select({ revision: schema.jobs.revision }).from(schema.jobs);
    expect(after.revision).toBeGreaterThan(before.revision);
  });
});

describe('correcting a response date is owner-only and refuses stale edits', () => {
  beforeEach(() => {
    requireOwner.mockReset();
    requireOwner.mockResolvedValue(undefined);
  });

  it('stops a stranger, then moves only the chosen response event', async () => {
    const id = (await addJob(db, {
      ...blank, company: 'Kake', appliedAt: new Date('2026-12-01T09:00:00Z'),
    }, 'applied')).id;
    await setStatus(db, id, 'rejected', new Date('2026-12-11T09:00:00Z'));
    const event = (await getJob(db, id))!.events.find((row) => row.status === 'rejected')!;
    const iso = event.at.toISOString();

    requireOwner.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(actions.setEventDateAction(id, event.id, iso, '2026-12-09')).rejects.toThrow('NEXT_REDIRECT');
    expect((await getJob(db, id))!.events).toContainEqual(expect.objectContaining({ id: event.id, at: event.at }));

    requireOwner.mockResolvedValue(undefined);
    expect(await actions.setEventDateAction(id, event.id, iso, '2026-12-09')).toBe(true);
    const moved = (await getJob(db, id))!.events.find((row) => row.id === event.id)!;
    expect(moved).toMatchObject({ status: 'rejected' });
    expect(dayOf(moved.at)).toBe('2026-12-09');
    // A page drawn before that change cannot overwrite it.
    expect(await actions.setEventDateAction(id, event.id, iso, '2026-12-08')).toBe(false);
    expect(await actions.setEventDateAction(id, event.id, event.at.toISOString(), 'not-a-day')).toBe(false);
  });
});
