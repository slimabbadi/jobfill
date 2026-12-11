import type { Page } from '@playwright/test';
import { expect, showLocalJobs, test, turnOnSync } from './fixtures';

async function addJob(dashboard: Page, company: string) {
  await dashboard.getByRole('button', { name: 'Add job' }).click();
  const drawer = dashboard.getByRole('dialog', { name: 'Add a job' });
  await drawer.getByLabel('Company').fill(company);
  await drawer.getByLabel('Role').fill('Bulk Engineer');
  await drawer.getByRole('button', { name: 'Add job' }).click();
  await expect(drawer).toBeHidden();
}

/** What the server holds for the jobs of these companies, so the test checks the sync, not the screen. */
async function serverStatuses(server: string, token: string, companies: string[]) {
  const response = await fetch(`${server}/api/sync?cursor=0`, { headers: { authorization: `Bearer ${token}` } });
  const { changes } = (await response.json()) as { changes: { job?: { company: string; status: string } }[] };
  return Object.fromEntries(companies.map((name) => [name, changes.findLast((c) => c.job?.company === name)?.job?.status]));
}

test('jobs moved together in the extension reach the server, and undo goes back through the queue', async ({ context, extensionId, server, token }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await turnOnSync(dashboard, server, token);
  await showLocalJobs(dashboard);
  await dashboard.getByRole('button', { name: 'List' }).click();

  const companies = ['Bulk Extension One', 'Bulk Extension Two'];
  for (const company of companies) await addJob(dashboard, company);

  await dashboard.getByLabel('Search applications').fill('Bulk Extension');
  await dashboard.getByLabel('Select Bulk Extension One').check();
  await dashboard.getByLabel('Select Bulk Extension Two').click({ modifiers: ['Shift'] });
  await expect(dashboard.getByText('2 selected')).toBeVisible();

  await dashboard.getByLabel('Move selected jobs to').selectOption('interviewing');
  await expect(dashboard.getByText('2 jobs moved to Interviewing.')).toBeVisible();
  await expect.poll(() => serverStatuses(server, token, companies)).toEqual({ 'Bulk Extension One': 'interviewing', 'Bulk Extension Two': 'interviewing' });

  await dashboard.getByRole('button', { name: 'Undo' }).click();
  await expect(dashboard.getByText('Moved 2 jobs back.')).toBeVisible();
  await expect.poll(() => serverStatuses(server, token, companies)).toEqual({ 'Bulk Extension One': 'applied', 'Bulk Extension Two': 'applied' });
});

test('jobs deleted together in the extension are deleted on the server, and undo brings them back', async ({ context, extensionId, server, token }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await turnOnSync(dashboard, server, token);
  await showLocalJobs(dashboard);
  await dashboard.getByRole('button', { name: 'List' }).click();

  const companies = ['Bulk Delete One', 'Bulk Delete Two'];
  for (const company of companies) await addJob(dashboard, company);
  await expect.poll(() => serverStatuses(server, token, companies)).toEqual({ 'Bulk Delete One': 'applied', 'Bulk Delete Two': 'applied' });

  await dashboard.getByLabel('Search applications').fill('Bulk Delete');
  await dashboard.getByLabel('Select all shown jobs').check();
  dashboard.once('dialog', (dialog) => void dialog.accept());
  await dashboard.getByRole('button', { name: 'Delete 2' }).click();
  await expect(dashboard.getByText('2 jobs deleted.')).toBeVisible();
  await expect.poll(() => serverStatuses(server, token, companies)).toEqual({ 'Bulk Delete One': undefined, 'Bulk Delete Two': undefined });

  await dashboard.getByRole('button', { name: 'Undo' }).click();
  await expect(dashboard.getByText('Brought back 2 jobs.')).toBeVisible();
  await expect.poll(() => serverStatuses(server, token, companies)).toEqual({ 'Bulk Delete One': 'applied', 'Bulk Delete Two': 'applied' });
});
