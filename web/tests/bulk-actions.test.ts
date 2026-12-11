import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testDatabase } from './fixtures/database';
import { addJob, listJobs } from '@/lib/jobs';

// The boundaries are mocked (who is signed in, Next's cache); the database and the actions are real.
const requireOwner = vi.hoisted(() => vi.fn());
const db = testDatabase();
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireOwner }));
vi.mock('@/lib/db', () => ({ get db() { return db; } }));

const actions = await import('@/lib/bulk-actions');

const blank = { company: '', title: 'Developer', location: '', url: '', notes: '', appliedAt: null };
const statuses = async () => Object.fromEntries((await listJobs(db)).map((j) => [j.company, j.status]));

beforeEach(() => {
  requireOwner.mockReset();
  requireOwner.mockResolvedValue(undefined);
});

describe('bulk actions are owner-only and validate what they are sent', () => {
  const jobIds = async (...companies: string[]) =>
    Promise.all(companies.map(async (company) => (await addJob(db, { ...blank, company }, 'applied')).id));

  it('stops a stranger before anything changes', async () => {
    const [a] = await jobIds('A');
    requireOwner.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(actions.bulkMoveJobsAction([a], 'offer')).rejects.toThrow('NEXT_REDIRECT');
    await expect(actions.bulkDeleteJobsAction([a])).rejects.toThrow('NEXT_REDIRECT');
    await expect(actions.bulkIgnoreEmailsAction([a], 'pending')).rejects.toThrow('NEXT_REDIRECT');
    expect(await statuses()).toEqual({ A: 'applied' });
  });

  it('counts a job once when its id is sent twice', async () => {
    const [a, b] = await jobIds('A', 'B');
    const { moved } = await actions.bulkMoveJobsAction([a, b, a], 'offer');
    expect(moved).toHaveLength(2);
    expect(await statuses()).toEqual({ A: 'offer', B: 'offer' });
  });

  it('refuses an empty list, too many ids, and an unknown status without changing anything', async () => {
    const [a] = await jobIds('A');
    const many = Array.from({ length: 501 }, (_, i) => `job-${i}`);
    await expect(actions.bulkMoveJobsAction([], 'offer')).rejects.toThrow();
    await expect(actions.bulkMoveJobsAction([a, ...many], 'offer')).rejects.toThrow();
    await expect(actions.bulkMoveJobsAction([a], 'archived')).rejects.toThrow();
    expect(await statuses()).toEqual({ A: 'applied' });
  });

  it('refuses a list state it does not know', async () => {
    await expect(actions.bulkIgnoreEmailsAction(['m1'], 'accepted')).rejects.toThrow();
  });

  it('needs a company to add a found application', async () => {
    await expect(actions.bulkAddFoundAction([{ ids: ['e1'], company: '  ', role: '' }])).rejects.toThrow();
  });
});
