import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

/** Puts one applied job on the server, as a device would. */
async function seedJob(id: string, company: string) {
  const now = Date.now();
  const response = await fetch(`${server()}/api/sync`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      kind: 'upsert',
      job: {
        id, company, title: 'Engineer', location: '', url: '', urlKey: '', source: '', status: 'applied', notes: '',
        appliedAt: now, createdAt: now, updatedAt: now, history: [{ status: 'applied', at: now }],
      },
    }),
  });
  expect(response.ok).toBe(true);
  return id;
}

/** The Posting & contacts panel; its title changes between the read and edit views. */
const panel = (page: Page) =>
  page.getByRole('region', { name: /^(Add posting|Edit posting|Posting) & contacts$/ });

test('posting text and contacts save, survive a reload, and clear back to nothing', async ({ page }) => {
  const id = await seedJob('reference-keep', 'Reference Co');
  await page.goto(`${server()}/jobs/${id}`);
  const card = panel(page);

  await card.getByRole('button', { name: 'Add details' }).click();
  await card.getByLabel('Description').fill('Senior Engineer\nBerlin office, hybrid.');
  await card.getByRole('button', { name: 'Add contact' }).click();
  await card.getByLabel('Contact 1 name').fill('Anna Weber');
  await card.getByLabel('Contact 1 role').fill('Recruiter');
  await card.getByLabel('Contact 1 email').fill('anna@example.de');
  await card.getByRole('button', { name: 'Save details' }).click();

  // The read view shows what was saved, with the contact's address as a mail link.
  await expect(card.getByRole('status')).toContainText('Saved.');
  await expect(card.getByText('Senior Engineer')).toBeVisible();
  await expect(card.getByText('Berlin office, hybrid.')).toBeVisible();
  await expect(card.getByRole('link', { name: 'anna@example.de' })).toHaveAttribute('href', 'mailto:anna%40example.de');

  // A reload reads the same value back from the server.
  await page.reload();
  await expect(card.getByText('Senior Engineer')).toBeVisible();
  await expect(card.getByText('Anna Weber')).toBeVisible();

  // Clearing both halves is a save too, and it also survives a reload.
  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByLabel('Description').fill('');
  await card.getByRole('button', { name: 'Remove contact 1' }).click();
  await card.getByRole('button', { name: 'Save details' }).click();
  await page.reload();
  await expect(card.getByRole('button', { name: 'Add details' })).toBeVisible();
  await expect(card).toContainText('Paste the posting and add the people you talk to.');
  await expect(card.locator('a[href^="mailto:"]')).toHaveCount(0);
});
