import { expect, test } from '@playwright/test';

const server = () => process.env.E2E_SERVER!;

/** A date before the analytics specs' 2019 ranges, so imported jobs never change their counts. */
const APPLIED = '2019-01-05';

test('spreadsheet import reviews, rejects and writes a file', async ({ page }) => {
  const run = Date.now().toString(36);
  const applied = `CSV Applied ${run}`;
  const saved = `CSV Saved ${run}`;
  const cancelled = `CSV Cancelled ${run}`;
  const csv = [
    'Company,Role,Status,Applied,Source,Tags,Favourite',
    `${applied},Engineer,Applied,${APPLIED},LinkedIn,"Frontend, Berlin",yes`,
    ',,,2019-01-05,,,',
    `${saved},Designer,,,,Backend,yes`,
  ].join('\n');

  await page.goto(`${server()}/settings`);
  await page.waitForLoadState('networkidle');
  const picker = () => page.locator('input[type=file][accept*="csv"]');
  const search = () => page.getByRole('searchbox', { name: 'Search jobs' });

  // A chosen file is only previewed, and Cancel leaves the board untouched.
  await picker().setInputFiles({
    name: 'cancelled.csv', mimeType: 'text/csv',
    buffer: Buffer.from(`Company,Role\n${cancelled},Engineer\n`),
  });
  await expect(page.getByText('1 row', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Preview import' }).click();
  await expect(page.getByRole('heading', { name: '1 job is ready' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Choose spreadsheet (CSV)' })).toBeVisible();

  // The real file: one malformed row is reported and the other two are imported together.
  await picker().setInputFiles({ name: 'jobs.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('3 rows', { exact: false })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Company' })).toHaveValue('0');
  await page.getByRole('button', { name: 'Preview import' }).click();
  const summary = page.getByRole('heading', { name: '2 jobs are ready' });
  await expect(summary).toBeVisible();
  await expect(page.getByText(/1 rejected/)).toBeVisible();
  await expect(page.getByText('Rejected rows (1)')).toBeVisible();

  // The dry run belongs to the setting it was made with; toggling asks for a new one.
  await page.getByRole('checkbox', { name: /Keep the status/ }).check();
  await expect(summary).toHaveCount(0);
  await page.getByRole('button', { name: 'Preview import' }).click();
  await expect(summary).toBeVisible();
  await page.getByRole('button', { name: 'Import 2 jobs' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Added 2 jobs.' })).toBeVisible();

  // Both landed on the board; the applied one kept its status and the other stayed saved.
  await page.goto(`${server()}/board`);
  await page.waitForLoadState('networkidle');
  await search().fill(applied);
  await expect(page.getByText(applied)).toBeVisible();
  await expect(page.locator('.board section[aria-label="Applied"]').getByText(applied)).toBeVisible();
  await expect(page.getByText('Frontend')).toBeVisible();

  await search().fill(saved);
  await expect(page.getByText(saved)).toBeVisible();
  const savedCard = page.locator('.board section[aria-label="To send"]').getByText(saved);
  await expect(savedCard).toBeVisible();

  // The imported tag and favourite survive a normal save from the job page's form.
  const href = await page.locator('.board section[aria-label="To send"]')
    .getByRole('link').filter({ hasText: saved }).getAttribute('href');
  await page.goto(`${server()}${href}`);
  await expect(page.locator('.job-meta')).toContainText('Favourite');
  await expect(page.locator('.job-meta')).toContainText('Backend');
  const form = page.locator('.job-form');
  await form.getByLabel('Notes').fill('Edited after import');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(form.getByRole('status')).toContainText('Saved.');
  await expect(page.locator('.job-meta')).toContainText('Favourite');
  await expect(page.locator('.job-meta')).toContainText('Backend');

  // The cancelled file was never written.
  await page.goto(`${server()}/board`);
  await page.waitForLoadState('networkidle');
  await search().fill(cancelled);
  await expect(page.getByText(cancelled)).toHaveCount(0);
  await expect(page.getByText(/No jobs match/)).toBeVisible();
});
