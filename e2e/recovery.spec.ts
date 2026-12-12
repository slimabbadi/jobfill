import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { expect, pullAllChanges, showLocalJobs, test, turnOnSync } from './fixtures';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

async function push(mutation: unknown) {
  const response = await fetch(`${server()}/api/sync`, { method: 'POST', headers: headers(), body: JSON.stringify(mutation) });
  expect(response.ok).toBe(true);
}

/** Puts one job on the server, as a device would. */
async function seedJob(id: string, company: string, title = 'Engineer', at = Date.now() - 7 * 86_400_000) {
  await push({
    kind: 'upsert',
    job: {
      id, company, title, location: '', url: '', urlKey: '', source: '', status: 'applied', notes: '',
      appliedAt: at, createdAt: at, updatedAt: at, history: [{ status: 'applied', at }],
    },
  });
}

const forget = async (ids: string[]) => {
  for (const id of ids) await push({ kind: 'delete', id, updatedAt: Date.now() + 60_000 });
};

const lastJob = async (id: string) =>
  (await pullAllChanges(server(), process.env.E2E_TOKEN!)).findLast((change) => change.job?.id === id)?.job;

async function addJob(dashboard: Page, company: string, title = 'Recovery Engineer') {
  await dashboard.getByRole('button', { name: 'Add job' }).click();
  const drawer = dashboard.getByRole('dialog', { name: 'Add a job' });
  await drawer.getByLabel('Company').fill(company);
  await drawer.getByLabel('Role').fill(title);
  await drawer.getByRole('button', { name: 'Add job' }).click();
  await expect(drawer).toBeHidden();
}

test('a deleted job waits in Trash until it is restored or emptied, and a stale push cannot revive it', async ({ page }) => {
  const id = 'recovery-trash';
  await seedJob(id, 'Trash Recovery Co', 'Recovery Engineer');
  await page.goto(`${server()}/jobs/${id}`);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page).toHaveURL(`${server()}/trash`);

  const row = page.getByRole('region', { name: 'Trash Recovery Co' });
  await expect(row).toBeVisible();
  await expect(row.getByText(/Deleted \d/)).toBeVisible();
  await page.goto(`${server()}/board`);
  await expect(page.getByText('Trash Recovery Co')).toHaveCount(0);

  await page.goto(`${server()}/trash`);
  await row.getByRole('button', { name: 'Restore' }).click();
  await page.goto(`${server()}/board`);
  await expect(page.getByText('Trash Recovery Co')).toBeVisible();

  // Delete again, then empty Trash with the confirmation.
  await page.goto(`${server()}/jobs/${id}`);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page).toHaveURL(`${server()}/trash`);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Empty Trash' }).click();
  await expect(page.getByRole('region', { name: 'Trash Recovery Co' })).toHaveCount(0);

  // A device that never pulled the delete pushes the old job: the blank marker keeps it gone.
  await push({
    kind: 'upsert',
    job: {
      id, company: 'Trash Recovery Co', title: 'Recovery Engineer', location: '', url: '', urlKey: '', source: '',
      status: 'applied', notes: '', appliedAt: 10, createdAt: 10, updatedAt: 20,
      history: [{ status: 'applied', at: 10 }],
    },
  });
  await page.goto(`${server()}/board`);
  await expect(page.getByText('Trash Recovery Co')).toHaveCount(0);
  await page.goto(`${server()}/trash`);
  await expect(page.getByRole('region', { name: 'Trash Recovery Co' })).toHaveCount(0);
});

test('undo on the job page takes back the status and its timeline entry, once', async ({ page }) => {
  const id = 'recovery-undo';
  await seedJob(id, 'Undo Recovery Co');
  try {
    await page.goto(`${server()}/jobs/${id}`);
    await page.getByRole('button', { name: 'Interviewing' }).click();
    await expect(page.getByText('Moved to Interviewing.')).toBeVisible();
    await expect(page.getByText('back to Applied')).toBeVisible();

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Moved to Interviewing.')).toHaveCount(0);
    await expect(page.locator('.timeline li').filter({ hasText: 'Interviewing' })).toHaveCount(0);
    await expect.poll(async () => (await lastJob(id))?.status).toBe('applied');
    await expect.poll(async () => (await lastJob(id))?.history?.map((entry) => entry.status) ?? []).toEqual(['applied']);
    // The change is spent, so no second Undo is offered.
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  } finally {
    await forget([id]);
  }
});

test('the add form names a similar job, clears it on change, and keeps typed fields after a failed submit', async ({ page }) => {
  const id = 'recovery-similar';
  await seedJob(id, 'Similar Recovery Co', 'Designer');
  try {
    await page.goto(`${server()}/jobs/new`);
    await page.getByLabel('Company').fill('Similar Recovery Co');
    await page.getByLabel('Role').fill('Designer');
    await expect(page.getByText(/You already track Similar Recovery Co — Designer/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add anyway' })).toBeVisible();
    await expect(page.locator('input[name="duplicate"]')).toHaveCount(1);

    // A different pair is not the saved job: the notice and its continue-anyway marker go at once.
    await page.getByLabel('Role').fill('Engineer');
    await expect(page.getByRole('button', { name: 'Add job' })).toBeVisible();
    await expect(page.locator('input[name="duplicate"]')).toHaveCount(0);
    await page.getByLabel('Role').fill('Designer');
    await expect(page.getByText(/You already track Similar Recovery Co — Designer/)).toBeVisible();

    // A failed submit keeps everything typed.
    await page.getByLabel('Link to the posting').fill('ftp://example.com/job');
    await page.getByLabel('Location').fill('Berlin');
    await page.getByLabel('Notes').fill('Keep these notes');
    await page.getByRole('button', { name: 'Add anyway' }).click();
    await expect(page.getByText('Check the link. It should start with https://')).toBeVisible();
    await expect(page.getByLabel('Link to the posting')).toHaveValue('ftp://example.com/job');
    await expect(page.getByLabel('Location')).toHaveValue('Berlin');
    await expect(page.getByLabel('Notes')).toHaveValue('Keep these notes');
    await expect(page.getByLabel('Company')).toHaveValue('Similar Recovery Co');
    await expect(page.getByLabel('Role')).toHaveValue('Designer');
  } finally {
    await forget([id]);
  }
});

test('ignored mail restores from Settings, filing itself under a job already on the board', async ({ page }) => {
  const id = 'recovery-filed';
  await seedJob(id, 'Filedco', 'Developer', Date.now() - 7 * 86_400_000);
  const mail = [
    { id: 'recovery-ignored-new', subject: 'Your application at Nowhere', kind: 'received', state: 'ignored', company: 'Nowhere', role: 'Developer' },
    { id: 'recovery-ignored-filed', subject: 'Filedco | Your application', kind: 'rejected', state: 'ignored', company: 'Filedco', role: 'Developer' },
  ];
  await run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', JSON.stringify(mail)], {
    cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
  });
  try {
    await page.goto(`${server()}/settings`);
    await expect(page.getByRole('heading', { name: 'Ignored mail' })).toBeVisible();
    await page.getByRole('button', { name: 'Restore Nowhere' }).click();
    await page.getByRole('button', { name: 'Restore Filedco' }).click();
    await expect(page.getByRole('heading', { name: 'Ignored mail' })).toHaveCount(0);

    // Not on the board: back in Found for the owner.
    await page.goto(server());
    await expect(page.getByText('Nowhere').first()).toBeVisible();

    // On the board already: filed under it, and the rejection moves the job forward.
    await page.goto(`${server()}/jobs/${id}`);
    await expect(page.getByRole('button', { name: 'Rejected' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('Filedco | Your application')).toBeVisible();
  } finally {
    await run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', '--delete', JSON.stringify(mail.map((entry) => entry.id))], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });
    await forget([id]);
  }
});

test('extension undo sends the exact marker, and the server reverts the status and history', async ({ context, extensionId, server: api, token }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await turnOnSync(dashboard, api, token);
  await showLocalJobs(dashboard);
  await dashboard.getByRole('button', { name: 'List' }).click();

  await addJob(dashboard, 'Recovery Extension Co');
  const statusOnServer = async () =>
    (await pullAllChanges(api, token)).findLast((change) => change.job?.company === 'Recovery Extension Co')?.job;
  await dashboard.getByLabel('Status for Recovery Extension Co').selectOption('interviewing');
  await expect(dashboard.getByText('Recovery Extension Co moved to Interviewing.')).toBeVisible();
  await expect.poll(async () => (await statusOnServer())?.status).toBe('interviewing');

  await dashboard.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(dashboard.getByText('Recovery Extension Co is back in Applied.')).toBeVisible();
  await expect.poll(async () => (await statusOnServer())?.status).toBe('applied');
  await expect.poll(async () => (await statusOnServer())?.history?.map((entry) => entry.status) ?? []).toEqual(['applied']);
});

test('the extension warns before saving an edit that would duplicate another saved job', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await addJob(dashboard, 'Warn Recovery Co', 'First Role');
  await addJob(dashboard, 'Warn Recovery Co', 'Second Role');

  await dashboard.locator('.card', { hasText: 'Second Role' }).click();
  const drawer = dashboard.getByRole('dialog', { name: 'Warn Recovery Co' });
  await drawer.getByLabel('Role').fill('First Role');
  await drawer.getByRole('button', { name: 'Save changes' }).click();
  await expect(drawer.getByText(/Saving would track it twice/)).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Save anyway' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Save anyway' }).click();
  await expect(drawer).toBeHidden();
});
