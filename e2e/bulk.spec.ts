import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;

const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

async function push(mutation: unknown) {
  const response = await fetch(`${server()}/api/sync`, { method: 'POST', headers: headers(), body: JSON.stringify(mutation) });
  expect(response.ok).toBe(true);
}

/** Puts applied jobs on the server, as a device would. Returns their ids. */
async function seedJobs(prefix: string, companies: string[]) {
  const now = Date.now();
  const ids = companies.map((_, i) => `${prefix}-${i}`);
  for (const [i, company] of companies.entries()) {
    const job = {
      id: ids[i], company, title: 'Engineer', location: '', url: '', urlKey: '', source: '', status: 'applied', notes: '',
      appliedAt: now, createdAt: now, updatedAt: now, history: [{ status: 'applied', at: now }],
    };
    await push({ kind: 'upsert', job });
  }
  return ids;
}

/** The statuses the server holds, so a test checks what was saved, not just what is drawn. */
async function statuses(ids: string[]) {
  const response = await fetch(`${server()}/api/sync?cursor=0`, { headers: headers() });
  const { changes } = (await response.json()) as { changes: { kind: string; job?: { id: string; status: string } }[] };
  return Object.fromEntries(ids.map((id) => [id, changes.find((c) => c.job?.id === id)?.job?.status]));
}

const forget = async (ids: string[]) => {
  for (const id of ids) await push({ kind: 'delete', id, updatedAt: Date.now() + 60_000 });
};

const stageCount = (page: Page, name: string) => page.locator('.board > section', { has: page.getByRole('heading', { name }) }).locator('.column-head .count');

test('long job lists show a preview and bulk selection follows the shown cards', async ({ page }) => {
  const ids = await seedJobs('preview-board', Array.from({ length: 10 }, (_, i) => `Previewco ${i + 1}`));
  try {
    await page.goto(`${server()}/board?q=Previewco&sort=company`);
    const applied = page.getByRole('region', { name: 'Applied' });
    const expand = applied.getByRole('button', { name: 'Show 2 more' });
    await expect(stageCount(page, 'Applied')).toHaveText('10');
    await expect(applied.getByRole('link', { name: /Previewco/ })).toHaveCount(8);
    await expect(expand).toHaveAttribute('aria-expanded', 'false');

    const selectAll = applied.getByLabel('Select all in Applied');
    await selectAll.check();
    await expect(page.getByText('8 selected')).toBeVisible();
    await expand.press('Enter');
    await expect(applied.getByRole('link', { name: /Previewco/ })).toHaveCount(10);
    await selectAll.click();
    await expect(page.getByText('10 selected')).toBeVisible();

    await applied.getByRole('button', { name: 'Show fewer' }).click();
    await expect(page.getByText('8 selected')).toBeVisible();
    await expect(applied.getByRole('link', { name: /Previewco 10/ })).toHaveCount(0);
    await page.getByLabel('Search jobs').fill('Previewco 10');
    await expect(applied.getByRole('link', { name: /Previewco 10/ })).toBeVisible();
    await expect(expand).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${server()}/?jobs-q=Previewco`);
    const waiting = page.getByRole('region', { name: /Waiting to hear/ });
    await expect(waiting.getByRole('link', { name: /Previewco/ })).toHaveCount(8);
    await waiting.getByRole('button', { name: 'Show 2 more' }).click();
    await expect(waiting.getByRole('link', { name: /Previewco/ })).toHaveCount(10);
  } finally {
    await forget(ids);
  }
});

test('picks jobs on the board, moves them together, and undoes the move', async ({ page }) => {
  const ids = await seedJobs('bulk-board', ['Bulkco Alpha', 'Bulkco Beta', 'Bulkco Gamma', 'Bulkco Delta']);
  try {
    await page.goto(`${server()}/board`);
    // The search narrows what "select all" means.
    await page.getByLabel('Search jobs').fill('Bulkco');
    await page.getByLabel('Select Bulkco Alpha').check();
    await page.getByLabel('Select Bulkco Gamma').click({ modifiers: ['Shift'] });
    await expect(page.getByText('3 selected')).toBeVisible();

    await page.getByLabel('Move selected jobs to').selectOption('interviewing');
    await expect(page.getByText('3 jobs moved to Interviewing.')).toBeVisible();
    await expect(page.getByText('selected')).toBeHidden();
    await expect.poll(() => statuses(ids)).toEqual({
      'bulk-board-0': 'interviewing', 'bulk-board-1': 'interviewing', 'bulk-board-2': 'interviewing', 'bulk-board-3': 'applied',
    });
    await expect(stageCount(page, 'Interviewing')).toHaveText('3');

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Moved 3 jobs back.')).toBeVisible();
    await expect.poll(() => statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));

    // Ctrl+A picks what the search shows, and Escape lets go.
    await page.getByLabel('Select Bulkco Delta').focus();
    await page.keyboard.press('Control+A');
    await expect(page.getByText('4 selected')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('4 selected')).toBeHidden();
  } finally {
    await forget(ids);
  }
});

test('accepts every reply that has a job, together, and undoes it', async ({ page }) => {
  const ids = await seedJobs('bulk-reply', ['Replyco One', 'Replyco Two', 'Replyco Three']);
  try {
    const mail = [
      { id: 'bulk-mail-0', jobId: ids[0], subject: 'Replyco interview', kind: 'interview' },
      { id: 'bulk-mail-1', jobId: ids[1], subject: 'Replyco offer', kind: 'offer' },
      { id: 'bulk-mail-2', jobId: ids[2], subject: 'Replyco rejection', kind: 'rejected' },
    ];
    await run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', JSON.stringify(mail)], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });

    await page.goto(server());
    await expect(page.getByRole('button', { name: /Replies to check/ })).toBeVisible();
    // Nothing changes until it is accepted.
    expect(await statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));

    await page.getByRole('button', { name: 'Select all' }).click();
    await page.getByRole('button', { name: 'Accept 3' }).click();
    await expect(page.getByText('3 replies accepted, 3 statuses changed.')).toBeVisible();
    await expect.poll(() => statuses(ids)).toEqual({ 'bulk-reply-0': 'interviewing', 'bulk-reply-1': 'offer', 'bulk-reply-2': 'rejected' });
    await expect(page.getByLabel(/Select reply:/)).toHaveCount(0);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('3 replies back in Replies to check.')).toBeVisible();
    await expect.poll(() => statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));
    await expect(page.getByLabel(/Select reply:/)).toHaveCount(3);

    // Folding a section is remembered.
    await page.getByRole('button', { name: /Replies to check/ }).click();
    await page.reload();
    await expect(page.getByRole('button', { name: /Replies to check/ })).toHaveAttribute('aria-expanded', 'false');
  } finally {
    await forget(ids);
  }
});

test('date and status filters survive history navigation and limit a bulk move', async ({ page }) => {
  const prefix = 'filter-board';
  const recent = Date.now() - 3_600_000;
  const rows = [
    { id: `${prefix}-recent`, company: 'Filterco Recent', status: 'applied', appliedAt: recent },
    { id: `${prefix}-second`, company: 'Filterco Second', status: 'applied', appliedAt: recent - 60_000 },
    { id: `${prefix}-old`, company: 'Filterco Old', status: 'applied', appliedAt: recent - 42 * 86_400_000 },
    { id: `${prefix}-interview`, company: 'Filterco Interview', status: 'interviewing', appliedAt: recent },
  ];
  try {
    for (const row of rows) {
      await push({ kind: 'upsert', job: {
        ...row, title: 'Engineer', location: 'Berlin', url: '', urlKey: '', source: 'Email', notes: '',
        createdAt: row.appliedAt, updatedAt: recent, history: [{ status: row.status, at: row.appliedAt }],
      } });
    }
    await page.goto(`${server()}/board`);
    await page.getByLabel('Search jobs').fill('Filterco');
    await expect(page.getByText('4 of', { exact: false })).toBeVisible();

    await page.getByLabel('Select Filterco Old').check();
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await expect(page.getByLabel('Date range')).toBeVisible();
    await page.keyboard.press('/');
    await expect(page.getByLabel('Search jobs')).toBeFocused();
    await page.getByRole('checkbox', { name: 'Applied', exact: true }).check();
    await expect(page.getByLabel('Select Filterco Interview')).toHaveCount(0);
    await page.getByLabel('Date range').selectOption('7d');
    await expect(page.getByLabel('Select Filterco Old')).toHaveCount(0);
    await expect(page.getByText('1 selected')).toHaveCount(0);
    await expect(page).toHaveURL(/q=Filterco&status=applied&date=7d/);

    await page.goBack();
    await expect(page.getByLabel('Select Filterco Old')).toBeVisible();
    await page.goForward();
    await expect(page.getByLabel('Select Filterco Old')).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel('Search jobs')).toHaveValue('Filterco');

    await page.getByLabel('Select Filterco Recent').check();
    await page.getByRole('button', { name: /^Select all \d+$/ }).click();
    await expect(page.getByText('2 selected')).toBeVisible();
    await page.getByLabel('Move selected jobs to').selectOption('interviewing');
    await expect(page.getByText('2 jobs moved to Interviewing.')).toBeVisible();
    await expect(page.getByText('No jobs match.')).toBeVisible();
    await expect.poll(() => statuses(rows.map((row) => row.id))).toEqual({
      'filter-board-recent': 'interviewing', 'filter-board-second': 'interviewing',
      'filter-board-old': 'applied', 'filter-board-interview': 'interviewing',
    });
  } finally {
    await forget(rows.map((row) => row.id));
  }
});

test('a failed bulk move restores cards and shows a dismissible notice', async ({ page }) => {
  const ids = await seedJobs('bulk-failure', ['Rollbackco One', 'Rollbackco Two']);
  try {
    await page.goto(`${server()}/board?q=Rollbackco`);
    await page.getByLabel('Select Rollbackco One').check();
    await page.getByRole('button', { name: /^Select all \d+$/ }).click();
    await page.route('**/board?*', (route) => route.request().headers()['next-action'] ? route.abort() : route.continue());
    await page.getByLabel('Move selected jobs to').selectOption('interviewing');
    await expect(page.getByText('That didn’t save. Check your connection and try again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dismiss' })).toBeVisible();
    await expect(stageCount(page, 'Applied')).toHaveText('2');
    await expect(stageCount(page, 'Interviewing')).toHaveText('0');
    expect(await statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));
  } finally {
    await forget(ids);
  }
});

test('typing during a bulk move keeps its confirmation and saves the search afterward', async ({ page }) => {
  const ids = await seedJobs('bulk-typing', ['Typingco One', 'Typingco Two']);
  try {
    await page.goto(`${server()}/board`);
    await page.getByLabel('Select Typingco One').check();
    await expect(page.getByText('1 selected')).toBeVisible();

    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route('**/board', async (route) => {
      if (route.request().headers()['next-action']) {
        held.resolve();
        await release.promise;
      }
      await route.continue();
    });

    try {
      await page.getByLabel('Move selected jobs to').selectOption('interviewing');
      await held.promise;
      await page.getByLabel('Search jobs').fill('Typingco');
      await expect(page.getByLabel('Sort jobs')).toBeDisabled();
      await page.clock.install();
      await page.clock.runFor(250);
      await expect(page).toHaveURL(/\/board$/);
    } finally {
      release.resolve();
    }

    await expect(page.getByText('1 job moved to Interviewing.')).toBeVisible();
    await page.clock.runFor(250);
    await expect(page).toHaveURL(/q=Typingco/);
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    expect(await statuses(ids)).toEqual({ 'bulk-typing-0': 'interviewing', 'bulk-typing-1': 'applied' });
  } finally {
    await forget(ids);
  }
});
