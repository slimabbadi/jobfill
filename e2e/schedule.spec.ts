import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { pullAllChanges } from './fixtures';

const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

async function push(mutation: unknown) {
  const response = await fetch(`${server()}/api/sync`, { method: 'POST', headers: headers(), body: JSON.stringify(mutation) });
  expect(response.ok).toBe(true);
}

/** The owner's calendar day, n days from today, counted the way the app counts it. */
const ownerDay = (n: number) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
};

/** Puts one applied job on the server, as a device would. */
async function seedJob(id: string, company: string) {
  const now = Date.now();
  await push({
    kind: 'upsert',
    job: {
      id, company, title: 'Engineer', location: '', url: '', urlKey: '', source: '', status: 'applied', notes: '',
      appliedAt: now, createdAt: now, updatedAt: now, history: [{ status: 'applied', at: now }],
    },
  });
  return id;
}

/** What the server holds for a job, so a test checks what was saved, not just what is drawn. */
async function serverStatus(id: string) {
  const changes = await pullAllChanges(server(), process.env.E2E_TOKEN!);
  return changes.find((c) => c.job?.id === id)?.job?.status;
}

/** Schedules one item on a job's page with the add form. */
async function scheduleItem(page: Page, kind: string, day: string, notes: string, time?: string) {
  const form = page.getByRole('region', { name: 'Schedule' });
  await form.getByLabel('Kind').selectOption(kind);
  if (time !== undefined) await form.getByLabel('Time of day').fill(time);
  await form.getByLabel('When').fill(day);
  if (notes) await form.getByLabel('Notes', { exact: true }).fill(notes);
  await form.getByRole('button', { name: 'Schedule' }).click();
  await expect(form.getByRole('status')).toContainText('Scheduled.');
}

/** The Today section that groups scheduled items. */
const scheduleOnToday = (page: Page) => page.getByRole('region', { name: /Schedule \d/ });

/** One group on Today, by its heading: Overdue, Today, or the next seven days. */
const groupOnToday = (page: Page, title: string | RegExp) =>
  page.getByRole('heading', { name: title }).locator('..');

test('a follow-up lands on Today, leaves when it is done, and comes back on reopen', async ({ page }) => {
  const id = await seedJob('schedule-followup', 'Followup Co');
  await page.goto(`${server()}/jobs/${id}`);
  await scheduleItem(page, 'Follow-up', ownerDay(0), 'Ask about the video task');

  await page.goto(`${server()}/`);
  const row = scheduleOnToday(page).getByRole('link', { name: /Followup Co/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText('Follow-up');
  await expect(groupOnToday(page, /^Today \d/).getByRole('link', { name: /Followup Co/ })).toBeVisible();
  await row.click();

  // Completing is the owner's act, and it never touches the job's status.
  const jobPage = page.getByRole('region', { name: 'Schedule' });
  await jobPage.getByRole('button', { name: 'Done' }).click();
  await expect(jobPage.getByText(/Done · /)).toBeVisible();
  await page.goto(`${server()}/`);
  await expect(scheduleOnToday(page).getByRole('link', { name: /Followup Co/ })).toBeHidden();
  expect(await serverStatus(id)).toBe('applied');

  await page.goto(`${server()}/jobs/${id}`);
  await page.getByRole('region', { name: 'Schedule' }).getByRole('button', { name: 'Reopen' }).click();
  await page.goto(`${server()}/`);
  await expect(scheduleOnToday(page).getByRole('link', { name: /Followup Co/ })).toBeVisible();
  expect(await serverStatus(id)).toBe('applied');
});

test('a follow-up from a waiting row opens prefilled and is saved only when confirmed', async ({ page }) => {
  const id = await seedJob('schedule-quick-followup', 'Quickfollow Co');
  await page.goto(`${server()}/`);

  const waiting = page.getByRole('region', { name: /Waiting to hear \d/ });
  const row = waiting.getByRole('listitem').filter({ hasText: 'Quickfollow Co' });
  await row.getByRole('button', { name: 'Follow up' }).click();

  // The schedule form opens filled in for a follow-up on this job, today, and nothing is saved yet.
  const form = row.locator('form');
  await expect(form.getByLabel('Kind')).toHaveValue('follow-up');
  await expect(form.getByLabel('When')).toHaveValue(ownerDay(0));
  await expect(row.getByText('The job’s status stays as it is.')).toBeVisible();
  await expect(scheduleOnToday(page).getByRole('link', { name: /Quickfollow Co/ })).toHaveCount(0);

  await form.getByLabel('Notes', { exact: true }).fill('Nudge about the next step');
  await form.getByRole('button', { name: 'Schedule' }).click();

  // Confirming puts it on the schedule; the job itself is exactly where it was.
  await expect(scheduleOnToday(page).getByRole('link', { name: /Quickfollow Co/ })).toContainText('Nudge about the next step');
  expect(await serverStatus(id)).toBe('applied');
});

test('an interview keeps its time of day, and rescheduling moves it between groups', async ({ page }) => {
  const id = await seedJob('schedule-interview', 'Interview Co');
  await page.goto(`${server()}/jobs/${id}`);
  await scheduleItem(page, 'Interview', ownerDay(3), 'Panel with the team', '14:30');

  await page.goto(`${server()}/`);
  const upcoming = groupOnToday(page, /Next 7 days \d/);
  await expect(upcoming.getByRole('link', { name: /Interview Co/ })).toBeVisible();
  await expect(upcoming.getByRole('link', { name: /Interview Co/ })).toContainText('Interview at 14:30');

  // Reschedule into the past: the item needs the owner, so Today says so in amber.
  await page.goto(`${server()}/jobs/${id}`);
  const row = page.getByRole('region', { name: 'Schedule' }).getByRole('listitem');
  await row.getByRole('button', { name: 'Edit' }).click();
  await row.getByLabel('Day', { exact: true }).fill(ownerDay(-3));
  await row.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row).toContainText('Interview at 14:30');
  await expect(row).toContainText('3 days overdue');
  await expect(row).toHaveAttribute('data-over');

  await page.goto(`${server()}/`);
  const overdue = groupOnToday(page, /Overdue \d/);
  await expect(overdue.getByRole('link', { name: /Interview Co/ })).toContainText('3 days overdue');
  // Nothing here decided anything for the owner.
  expect(await serverStatus(id)).toBe('applied');
});

test('deleting a scheduled item asks first', async ({ page }) => {
  const id = await seedJob('schedule-delete', 'Deadline Co');
  await page.goto(`${server()}/jobs/${id}`);
  await scheduleItem(page, 'Application deadline', ownerDay(1), 'Closes after this');

  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('Application deadline');
    void dialog.accept();
  });
  await page.getByRole('region', { name: 'Schedule' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('region', { name: 'Schedule' })).toContainText('Nothing scheduled yet.');

  await page.goto(`${server()}/`);
  // The job itself stays in the waiting list; only its schedule is gone from Today.
  await expect(scheduleOnToday(page).getByRole('link', { name: /Deadline Co/ })).toHaveCount(0);
  expect(await serverStatus(id)).toBe('applied');
});

test('a closed job keeps its schedule on its page, but Today stops asking for it', async ({ page }) => {
  const id = await seedJob('schedule-closed', 'Closed Co');
  await page.goto(`${server()}/jobs/${id}`);
  await scheduleItem(page, 'Follow-up', ownerDay(0), 'While the job was open');
  await push({ kind: 'status', id, status: 'rejected', updatedAt: Date.now() + 60_000 });

  await page.goto(`${server()}/`);
  // The schedule no longer asks for anything; the rejected job is not on Today either way.
  await expect(scheduleOnToday(page).getByRole('link', { name: /Closed Co/ })).toHaveCount(0);

  await page.goto(`${server()}/jobs/${id}`);
  const schedule = page.getByRole('region', { name: 'Schedule' });
  await expect(schedule).toContainText('This job is closed, so these no longer appear on Today.');
  await expect(schedule.getByText('While the job was open')).toBeVisible();
});
