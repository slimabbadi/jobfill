import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';
import { testDatabase } from './fixtures/database';
import { addJob, getJob, listJobs } from '@/lib/jobs';

// The boundaries are mocked; the database, the writes and the actions are real.
const requireOwner = vi.hoisted(() => vi.fn());
const rematchCached = vi.hoisted(() => vi.fn());
const currentJudge = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() => vi.fn());
const db = testDatabase();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireOwner, getAuth: vi.fn(), viewer: vi.fn() }));
vi.mock('@/lib/db', () => ({ get db() { return db; } }));
vi.mock('@/lib/emails', () => ({
  acceptEmail: vi.fn(), addFound: vi.fn(), foundEmailEvidence: vi.fn(),
  ignoreFound: vi.fn(), ignoreEmail: vi.fn(), rematchCached,
}));
vi.mock('@/lib/judge', () => ({
  currentJudge, availableJudges: () => [], chooseJudge: vi.fn(),
}));

const actions = await import('@/lib/actions');
const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };

const form = (over: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({ company: 'Acme', title: 'Developer', status: 'applied', ...over })) {
    data.set(key, value);
  }
  return data;
};

const backupJob = {
  id: 'backup-action', company: 'Acme', title: 'Developer', location: '', url: '', urlKey: '', source: '',
  status: 'saved', notes: '', createdAt: 1, updatedAt: 1, history: [],
};

beforeEach(() => {
  requireOwner.mockReset();
  requireOwner.mockResolvedValue(undefined);
  rematchCached.mockReset();
  rematchCached.mockRejectedValue(new Error('judge offline'));
  currentJudge.mockReset();
  currentJudge.mockResolvedValue('words');
  redirect.mockReset();
});

it('add job still redirects when rematching replies fails', async () => {
  await expect(actions.addJobAction(null, form())).resolves.toBeUndefined();
  expect(redirect).toHaveBeenCalledWith(expect.stringMatching(/^\/jobs\//));
  expect((await listJobs(db)).map((job) => job.company)).toEqual(['Acme']);
});

it('save job still reports success when rematching replies fails', async () => {
  const id = (await addJob(db, { ...blank, company: 'Acme', title: 'Developer' }, 'saved')).id;
  const result = await actions.saveJobAction(id, null, form({ notes: 'A note' }));
  expect(result).toEqual({ message: 'Saved.' });
  expect((await getJob(db, id))!.job.notes).toBe('A note');
});

it('backup import still reports the added count when rematching replies fails', async () => {
  const message = await actions.importAction([backupJob]);
  expect(message).toBe('Added 1 job.');
  expect((await listJobs(db)).map((job) => job.company)).toEqual(['Acme']);
});

it('CSV import still reports the added count when rematching replies fails', async () => {
  const result = await actions.importCsvAction({
    headers: ['Company', 'Role'],
    rows: [{ line: 2, cells: ['Acme', 'Developer'] }],
    mapping: { company: 0, title: 1 },
    withStatus: false,
  });
  expect(result).toMatchObject({ ok: true, result: { added: 1, saved: 1 } });
  expect((await listJobs(db)).map((job) => job.company)).toEqual(['Acme']);
});

it('names the failing field instead of blaming the link', async () => {
  const id = (await addJob(db, { ...blank, company: 'Acme', title: 'Developer' }, 'saved')).id;
  const salary = await actions.saveJobAction(id, null, form({ salary: 'x'.repeat(121) }));
  expect(salary.message).toMatch(/^Salary: /);

  const link = await actions.saveJobAction(id, null, form({ url: 'javascript:alert(1)' }));
  expect(link.message).toMatch(/^Link: /);
});

it('calls rematchCached only inside afterOwnerWrite', () => {
  const source = readFileSync(new URL('../lib/actions.ts', import.meta.url), 'utf8');
  expect([...source.matchAll(/rematchCached\(/g)]).toHaveLength(1);
  const helper = source.slice(
    source.indexOf('async function afterOwnerWrite'),
    source.indexOf('export async function addJobAction'),
  );
  expect(helper).toContain('rematchCached(');
});
