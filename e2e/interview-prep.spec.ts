import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

/** Puts one applied job on the server, as a device would, with the posting text it pasted. */
async function seedJob(id: string, company: string, postingText = '') {
  const now = Date.now();
  const response = await fetch(`${server()}/api/sync`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      kind: 'upsert',
      job: {
        id, company, title: 'Engineer', location: 'Berlin', url: `https://example.com/jobs/${id}`, urlKey: '', source: '',
        status: 'applied', notes: '', postingText, appliedAt: now, createdAt: now, updatedAt: now,
        history: [{ status: 'applied', at: now }],
      },
    }),
  });
  expect(response.ok).toBe(true);
  return id;
}

const panel = (page: Page) => page.getByRole('region', { name: /^(Add posting|Edit posting|Posting) & contacts$/ });
const prep = (page: Page) => page.getByRole('region', { name: 'Interview preparation' });
const schedule = (page: Page) => page.getByRole('region', { name: 'Schedule' });

test('the posting text pasted in the extension is pulled in with a preview, then saved', async ({ page }) => {
  const posting = 'Senior Engineer\n\nWe build things. Ask about on-call.';
  const id = await seedJob('prep-shortcut', 'Shortcut Co', posting);
  await page.goto(`${server()}/jobs/${id}`);
  const card = panel(page);

  await card.getByRole('button', { name: 'Add details' }).click();
  await card.getByRole('button', { name: 'Use posting text from Jobfill' }).click();
  // The preview shows the saved text and does not touch the field until the owner chooses.
  await expect(card.getByText('We build things. Ask about on-call.')).toBeVisible();
  await expect(card.getByLabel('Description')).toHaveValue('');

  await card.getByRole('button', { name: 'Replace' }).click();
  await expect(card.getByLabel('Description')).toHaveValue(posting);
  await card.getByRole('button', { name: 'Save details' }).click();
  await expect(card.getByRole('status')).toContainText('Saved.');

  await page.reload();
  await expect(card.getByText('We build things. Ask about on-call.')).toBeVisible();
});

test('says where to paste the posting text when the extension saved none', async ({ page }) => {
  const id = await seedJob('prep-no-posting', 'No Posting Co');
  await page.goto(`${server()}/jobs/${id}`);

  await panel(page).getByRole('button', { name: 'Add details' }).click();
  await panel(page).getByRole('button', { name: 'Use posting text from Jobfill' }).click();

  await expect(panel(page)).toContainText('No posting text is saved with this job in Jobfill.');
  await expect(panel(page)).toContainText('open Applications');
});

test('preparation keeps every round, exports the interview locally, and offers no export without one', async ({ page }) => {
  const id = await seedJob('prep-notes', 'Prep Co');
  await page.goto(`${server()}/jobs/${id}`);
  const card = prep(page);

  await expect(card).toContainText('No interview is scheduled');
  await expect(card.getByRole('button', { name: 'Export .ics' })).toHaveCount(0);

  await card.getByLabel('Notes', { exact: true }).fill('Reread the posting and the team page');
  await card.getByLabel('Questions to ask', { exact: true }).fill('Ask about on-call');
  await card.getByRole('button', { name: 'Save notes' }).click();
  await expect(card).toContainText('Reread the posting and the team page');

  await card.getByLabel('Notes', { exact: true }).fill('Second round: salary');
  await card.getByRole('button', { name: 'Save notes' }).click();
  await expect(card).toContainText('Second round: salary');
  // The first round is still there, not overwritten.
  await expect(card).toContainText('Reread the posting and the team page');

  await schedule(page).getByLabel('Kind').selectOption('interview');
  await schedule(page).getByLabel('When').fill('2026-12-20');
  await schedule(page).getByLabel('Time of day').fill('14:30');
  await schedule(page).getByRole('button', { name: 'Schedule' }).click();
  await expect(card.getByRole('button', { name: 'Export .ics' })).toBeVisible();

  await card.getByRole('button', { name: 'Export .ics' }).click();
  await expect(card.getByLabel('Event title')).toHaveValue('Interview for Engineer at Prep Co');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('button', { name: 'Download .ics' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('jobfill-interview-2026-12-20.ics');
  const file = await readFile((await download.path())!, 'utf8');
  // 14:30 in Berlin is 13:30 UTC in December, and the file is a calendar, not a page load.
  expect(file).toContain('DTSTART:20261220T133000Z');
  expect(file).toContain('DTEND:20261220T143000Z');
  expect(file).toContain('SUMMARY:Interview for Engineer at Prep Co');
  expect(file.endsWith('END:VCALENDAR\r\n')).toBe(true);
});

test('the templates saved on Settings fill the message on a job, with no send action', async ({ page }) => {
  const id = await seedJob('prep-templates', 'Template Co');
  await page.goto(`${server()}/settings`);
  const templates = page.getByRole('region', { name: 'Follow-up templates' });
  const german = templates.getByRole('group').first();

  await german.getByLabel('Subject').fill('Rückfrage zu {role} bei {company}');
  await templates.getByRole('button', { name: 'Save templates' }).click();
  await expect(templates).toContainText('Saved.');

  await page.goto(`${server()}/jobs/${id}`);
  const card = prep(page);
  await card.getByRole('button', { name: 'Deutsch' }).click();
  await expect(card.getByLabel('Subject', { exact: true })).toHaveValue('Rückfrage zu Engineer bei Template Co');
  await expect(card.getByRole('textbox', { name: 'Message' })).toHaveValue(/Sehr geehrte Damen und Herren/);
  // The message stays an editable field; Jobfill offers no way to send it.
  await expect(card.getByRole('textbox', { name: 'Message' })).toBeEditable();
  await expect(card.getByRole('button', { name: /send/i })).toHaveCount(0);
});
