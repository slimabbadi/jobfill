import { beforeEach, expect, it, vi } from 'vitest';
import { testDatabase } from './fixtures/database';
import { listJobs } from '@/lib/jobs';

// The boundaries are mocked; the database, the import and the action are real.
const requireOwner = vi.hoisted(() => vi.fn());
const rematchCached = vi.hoisted(() => vi.fn());
const currentJudge = vi.hoisted(() => vi.fn());
const db = testDatabase();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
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

beforeEach(() => {
  requireOwner.mockReset();
  requireOwner.mockResolvedValue(undefined);
  rematchCached.mockReset();
  currentJudge.mockReset();
  currentJudge.mockResolvedValue('words');
});

it('reports the added count when rematching after the commit fails', async () => {
  rematchCached.mockRejectedValue(new Error('judge offline'));

  const result = await actions.importCsvAction({
    headers: ['Company', 'Role'],
    rows: [{ line: 2, cells: ['Acme', 'Developer'] }],
    mapping: { company: 0, title: 1 },
    withStatus: false,
  });

  // The transaction committed before rematching; a later failure must not say nothing was imported.
  expect(result).toMatchObject({ ok: true, result: { added: 1, saved: 1 } });
  expect((await listJobs(db)).map((job) => job.company)).toEqual(['Acme']);
});
