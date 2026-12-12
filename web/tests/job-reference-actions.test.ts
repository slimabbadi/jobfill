import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testDatabase } from './fixtures/database';
import { addJob, deleteJob, listJobs } from '@/lib/jobs';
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
