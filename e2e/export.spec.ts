import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

async function push(mutation: unknown) {
  const response = await fetch(`${server()}/api/sync`, { method: 'POST', headers: headers(), body: JSON.stringify(mutation) });
  expect(response.ok).toBe(true);
}

async function download(page: Page, link: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: link }).click()]);
  const path = await file.path();
  return { name: file.suggestedFilename(), text: await readFile(path, 'utf8') };
}

const APPLIED = Date.UTC(2026, 10, 3, 9);
const ADDED = Date.UTC(2026, 10, 1, 9);
const kept = {
  id: 'export-kept', company: 'Müller & Söhne, GmbH', title: '=Engineer', location: 'Köln', url: 'https://jobs.example.com/export-kept',
  urlKey: 'jobs.example.com/export-kept', source: 'e2e', status: 'interviewing', notes: 'Said "hi", then\nwaited',
  appliedAt: APPLIED, createdAt: ADDED, updatedAt: APPLIED + 1000,
  history: [{ status: 'applied', at: APPLIED }, { status: 'interviewing', at: APPLIED + 1000 }],
};
// Its own URL: the server merges jobs that share one, and deleting the merged job would delete `kept`.
const removed = {
  ...kept, id: 'export-removed', company: 'Removedco', url: 'https://jobs.example.com/export-removed',
  urlKey: 'jobs.example.com/export-removed', history: [{ status: 'applied', at: APPLIED }],
};

test('Settings downloads the owner’s jobs as JSON and CSV, without deleted jobs or other data', async ({ page }) => {
  await push({ kind: 'upsert', job: kept });
  await push({ kind: 'upsert', job: removed });
  await push({ kind: 'delete', id: removed.id, updatedAt: Date.now() + 60_000 });
  try {
    await page.goto(`${server()}/settings`);
    const today = new Date().toISOString().slice(0, 10);

    const json = await download(page, 'Download JSON');
    expect(json.name).toBe(`jobfill-jobs-${today}.json`);
    const data = JSON.parse(json.text);
    expect(Object.keys(data).sort()).toEqual(['applications', 'exportedAt', 'format', 'version']);
    expect(data).toMatchObject({ format: 'jobfill-jobs', version: 1 });
    expect(new Date(data.exportedAt).toISOString()).toBe(data.exportedAt);
    const jobs = data.applications as { id: string; company: string }[];
    // Other tests share this database, so look only at the jobs this one made.
    expect(jobs.find((job) => job.id === kept.id)).toEqual(kept);
    expect(jobs.map((job) => job.id)).not.toContain(removed.id);
    expect(json.text).not.toContain('Removedco');

    const csv = await download(page, 'Download spreadsheet (CSV)');
    expect(csv.name).toBe(`jobfill-jobs-${today}.csv`);
    expect(csv.text.startsWith('﻿Company,Title,Location,Status,Applied,Added,Source,URL,Notes\r\n')).toBe(true);
    // Umlauts survive, a leading = is neutralised, and commas, quotes and line breaks are quoted.
    expect(csv.text).toContain(
      `"Müller & Söhne, GmbH",'=Engineer,Köln,Interviewing,2026-11-03,2026-11-01,e2e,https://jobs.example.com/export-kept,"Said ""hi"", then\nwaited"`,
    );
    expect(csv.text).not.toContain('Removedco');
  } finally {
    for (const { id } of [kept, removed]) await push({ kind: 'delete', id, updatedAt: Date.now() + 120_000 });
  }
});
