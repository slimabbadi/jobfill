import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/export/route';
import { addJob, deleteJob } from '@/lib/jobs';
import { testDatabase } from './fixtures/database';

const { getDb, viewer } = vi.hoisted(() => ({ getDb: vi.fn(), viewer: vi.fn() }));
vi.mock('@/lib/db', () => ({ get db() { return getDb(); } }));
vi.mock('@/lib/auth', () => ({ viewer }));

const db = testDatabase();
beforeEach(() => {
  getDb.mockReturnValue(db);
  viewer.mockResolvedValue('owner');
});

const download = (format?: string, authorization?: string) =>
  GET(new Request(`https://jobs.example.com/api/export${format ? `?format=${format}` : ''}`, {
    headers: authorization ? { authorization } : {},
  }));
const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };

it('lets only the signed-in owner download, never a device token or a stranger', async () => {
  await addJob(db, { ...blank, company: 'Acme' }, 'applied');
  for (const who of ['nobody', 'stranger']) {
    viewer.mockResolvedValue(who);
    const response = await download('json', 'Bearer device-token');
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).not.toContain('Acme');
  }
});

it('rejects an unknown format', async () => {
  expect((await download()).status).toBe(400);
  expect((await download('xlsx')).status).toBe(400);
});

it('downloads an uncached JSON file the import recognizes', async () => {
  const response = await download('json');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
  expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="jobfill-jobs-\d{4}-\d{2}-\d{2}\.json"$/);
  const data = await response.json();
  expect(data).toMatchObject({ format: 'jobfill-jobs', version: 3, applications: [] });
  // Nothing was saved on Settings, so the starter text is not in the file.
  expect(data).not.toHaveProperty('templates');
});

it('downloads a CSV that spreadsheets open as text, without deleted jobs', async () => {
  await addJob(db, { ...blank, company: '=HYPERLINK("https://evil.example")', title: 'Entwickler für Köln' }, 'applied');
  await addJob(db, { ...blank, company: 'Plain', notes: '- called back\nsecond line' }, 'saved');
  await deleteJob(db, (await addJob(db, { ...blank, company: 'Gone' }, 'saved')).id);

  const response = await download('csv');
  expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  expect(response.headers.get('content-disposition')).toMatch(/filename="jobfill-jobs-[\d-]+\.csv"$/);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const csv = new TextDecoder().decode(bytes);
  expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"")",Entwickler für Köln,`);
  expect(csv).toContain(`"'- called back\nsecond line"`);
  expect(csv).not.toContain('Gone');
  expect(csv.split('\r\n')).toHaveLength(3);
});
