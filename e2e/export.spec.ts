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
  return { name: file.suggestedFilename(), path, text: await readFile(path, 'utf8') };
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
    expect(data).toMatchObject({ format: 'jobfill-jobs', version: 2 });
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

test('a version 2 export imports back through Settings, posting text, contacts and schedule included', async ({ page }) => {
  const job = {
    id: 'export-roundtrip', company: 'Roundtrip Co', title: 'Engineer', location: '', url: 'https://jobs.example.com/roundtrip',
    urlKey: 'jobs.example.com/roundtrip', source: 'e2e', status: 'applied', notes: '',
    appliedAt: APPLIED, createdAt: ADDED, updatedAt: APPLIED,
    history: [{ status: 'applied', at: APPLIED }],
  };
  const ownerDay = (n: number) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    return new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  };
  const schedule = () => page.getByRole('region', { name: 'Schedule' });
  const card = () => page.getByRole('region', { name: /^(Add posting|Edit posting|Posting) & contacts$/ });

  await push({ kind: 'upsert', job });
  try {
    // The owner gives the job posting text, a contact and one finished follow-up, all through the UI.
    await page.goto(`${server()}/jobs/${job.id}`);
    await card().getByRole('button', { name: 'Add details' }).click();
    await card().getByLabel('Description').fill('Roundtrip posting\nTwo lines.');
    await card().getByRole('button', { name: 'Add contact' }).click();
    await card().getByLabel('Contact 1 name').fill('Anna Weber');
    await card().getByLabel('Contact 1 email').fill('anna@example.de');
    await card().getByRole('button', { name: 'Save details' }).click();
    await expect(card().getByRole('status')).toContainText('Saved.');

    const day = ownerDay(2);
    await schedule().getByLabel('Kind').selectOption('Follow-up');
    await schedule().getByLabel('When').fill(day);
    await schedule().getByLabel('Notes', { exact: true }).fill('Send the writing sample');
    await schedule().getByRole('button', { name: 'Schedule' }).click();
    await expect(schedule().getByRole('status')).toContainText('Scheduled.');
    await schedule().getByRole('button', { name: 'Done' }).click();
    await expect(schedule().getByText(/^Done · /)).toBeVisible();

    // The exported file carries all of it.
    await page.goto(`${server()}/settings`);
    const json = await download(page, 'Download JSON');
    const exported = (JSON.parse(json.text).applications as { id: string }[]).find((entry) => entry.id === job.id) as typeof job & {
      reference: { description: string; contacts: { name: string; email: string }[] };
      activities: { kind: string; day: string; notes: string; completedAt: number | null }[];
    };
    expect(exported.reference).toEqual({
      description: 'Roundtrip posting\nTwo lines.',
      contacts: [{ name: 'Anna Weber', role: '', email: 'anna@example.de' }],
    });
    expect(exported.activities).toEqual([
      { kind: 'follow-up', day, time: null, notes: 'Send the writing sample', completedAt: expect.any(Number) },
    ]);

    // Both halves are cleared on the job, so the import has something to bring back.
    await page.goto(`${server()}/jobs/${job.id}`);
    await card().getByRole('button', { name: 'Edit' }).click();
    await card().getByLabel('Description').fill('');
    await card().getByRole('button', { name: 'Remove contact 1' }).click();
    await card().getByRole('button', { name: 'Save details' }).click();
    await expect(card().getByRole('status')).toContainText('Saved.');
    page.once('dialog', (dialog) => { dialog.accept().catch((error) => console.error('Could not accept the dialog:', error)); });
    await schedule().getByRole('button', { name: 'Delete' }).click();
    await expect(schedule()).toContainText('Nothing scheduled yet.');

    // The same file, imported through Settings, fills in only what is missing.
    await page.goto(`${server()}/settings`);
    const chooser = page.getByLabel('Choose backup file');
    // The input's change handler attaches when React hydrates; a file set before that is silently ignored.
    await expect.poll(() => chooser.evaluate((input) => Object.keys(input).some((key) => key.startsWith('__reactProps')))).toBe(true);
    await chooser.setInputFiles(json.path);
    await expect(page.getByRole('status').filter({ hasText: /already here/ })).toContainText(
      'Posting details and schedule were added where they were missing, for 1 of',
    );

    await page.goto(`${server()}/jobs/${job.id}`);
    await expect(card().getByText('Roundtrip posting')).toBeVisible();
    await expect(card().getByRole('link', { name: 'anna@example.de' })).toHaveAttribute('href', 'mailto:anna%40example.de');
    await expect(schedule().getByText('Send the writing sample')).toBeVisible();
    // The follow-up is still finished, not back on Today asking for work.
    await expect(schedule().getByText(/^Done · /)).toBeVisible();
    await expect(schedule().getByRole('button', { name: 'Reopen' })).toBeVisible();
  } finally {
    await push({ kind: 'delete', id: job.id, updatedAt: Date.now() + 120_000 });
  }
});
