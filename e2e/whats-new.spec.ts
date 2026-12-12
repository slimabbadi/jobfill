import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

// Today's "New since your last visit" panel. Every test gets a fresh browser context, so its first visit
// is a first visit; the panel keeps what it has seen in this browser only.

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const server = () => process.env.E2E_SERVER!;

interface Mail {
  id: string;
  subject: string;
  kind: string;
  state?: 'pending' | 'found';
  company?: string;
  role?: string;
}

const made: string[] = [];
const mail = async (rows: Mail[], { live = false } = {}) => {
  made.push(...rows.map((r) => r.id));
  await run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', JSON.stringify(rows), ...(live ? ['--notify'] : [])], {
    cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
  });
};

test.afterEach(async () => {
  // Other tests share the database and would see these as replies.
  if (!made.length) return;
  await run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', '--delete', JSON.stringify(made.splice(0))], {
    cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
  });
});

const panel = (page: Page) => page.locator('[data-whats-new]');
const animation = (el: Locator) => el.evaluate((node) => getComputedStyle(node).animationName);
const seen = (page: Page) => page.evaluate(() => localStorage.getItem('jobfill:whats-new:seen'));
const stored = (page: Page) => page.evaluate(() => `${localStorage.getItem('jobfill:whats-new:seen')} ${sessionStorage.getItem('jobfill:whats-new:shown')}`);

/** Waits until the panel has checked what is new, so an absent panel means nothing to show. */
const settled = (page: Page) => expect(page.locator('[data-whats-new], [data-whats-new-empty]')).toHaveCount(1);

/** Opens Today and waits until its first look at what is new has been stored. */
async function openToday(page: Page) {
  await page.goto(server());
  await settled(page);
  // The marker renders before the observer's follow-up sync stores the first visit,
  // so waiting for the marker alone races that write.
  await expect.poll(() => seen(page)).not.toBeNull();
}

async function reload(page: Page) {
  await page.reload();
  await settled(page);
}

test('a backlog stays quiet on the first visit, and new mail is revealed once on the next', async ({ page, context }) => {
  await mail([{ id: 'wn-backlog', subject: 'Backlog reply', kind: 'interview', company: 'Backlogco', role: 'Designer' }]);
  await openToday(page);
  await expect(page.getByRole('button', { name: /Replies to check/ })).toBeVisible();
  await expect(panel(page)).toHaveCount(0);

  await mail([
    { id: 'wn-reply', subject: 'Interview at Arrivalco', kind: 'interview', company: 'Arrivalco', role: 'Engineer' },
    { id: 'wn-found', subject: 'Your application', kind: 'rejected', state: 'found', company: 'Foundco', role: 'Analyst' },
  ]);
  await reload(page);
  const news = panel(page);
  await expect(news.getByRole('heading', { name: 'New since your last visit' })).toBeVisible();
  await expect(news.getByRole('status')).toHaveText('1 reply to check and 1 application found in your email.');
  await expect(news.getByRole('listitem').filter({ hasText: 'Arrivalco, Engineer' })).toContainText('Interview invitation');
  await expect(news.getByRole('listitem').filter({ hasText: 'Foundco, Analyst' })).toContainText('Rejected');
  await expect(news).not.toContainText('Backlogco');
  await expect(news).toHaveAttribute('data-enter', 'true');
  expect(await animation(news)).not.toBe('none');
  expect(await animation(news.getByRole('listitem').first())).not.toBe('none');
  // Only one-way hashes are stored: no ids, names or subjects.
  expect(await stored(page)).not.toMatch(/wn-|Arrivalco|Foundco|Interview/);

  // The review links open the sections.
  await news.getByRole('link', { name: 'Review replies' }).click();
  await expect(page).toHaveURL(/#replies$/);

  // A reload keeps the panel in this tab, without replaying the reveal.
  await reload(page);
  await expect(panel(page).getByRole('status')).toHaveText('1 reply to check and 1 application found in your email.');
  await expect(panel(page)).not.toHaveAttribute('data-enter');
  await expect(panel(page).locator('[data-enter]')).toHaveCount(0);

  // Reopening Today in another tab shows nothing: it has all been seen.
  const other = await context.newPage();
  await openToday(other);
  await expect(other.getByRole('button', { name: /Replies to check/ })).toBeVisible();
  await expect(panel(other)).toHaveCount(0);

  // Dismissed, it stays gone, and the replies still wait in their own section.
  await panel(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(panel(page)).toHaveCount(0);
  await reload(page);
  await expect(panel(page)).toHaveCount(0);
});

test('mail that arrives while Today is open rises in, one arrival at a time', async ({ page }) => {
  const listening = page.waitForResponse((r) => r.url().endsWith('/api/events'));
  await openToday(page);
  await listening;
  await expect(panel(page)).toHaveCount(0);

  await mail([{ id: 'wn-live-1', subject: 'Offer from Liveco', kind: 'offer', company: 'Liveco', role: 'Lead' }], { live: true });
  const news = panel(page);
  await expect(news.getByRole('status')).toHaveText('1 reply to check.');
  await expect(news).toHaveAttribute('data-enter', 'true');

  await mail([{ id: 'wn-live-2', subject: 'Next steps', kind: 'interview', company: 'Laterco', role: 'Engineer' }], { live: true });
  await expect(news.getByRole('status')).toHaveText('2 replies to check.');
  // The panel stays put; only the new row rises in.
  await expect(news).not.toHaveAttribute('data-enter');
  await expect(news.getByRole('listitem').filter({ hasText: 'Laterco' })).toHaveAttribute('data-enter', 'true');
  await expect(news.getByRole('listitem').filter({ hasText: 'Liveco' })).not.toHaveAttribute('data-enter');
});

test('mail is not marked seen while the tab is hidden, and is revealed when it is shown', async ({ page }) => {
  // Lets the test hide and show the tab, which headless Chromium can't do by itself.
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'visibilityState', {
      configurable: true,
      get: () => (sessionStorage.getItem('e2e-hidden') ? 'hidden' : 'visible'),
    });
  });
  await openToday(page);
  const before = await seen(page);

  await page.evaluate(() => sessionStorage.setItem('e2e-hidden', '1'));
  await mail([{ id: 'wn-hidden', subject: 'Hello', kind: 'received', company: 'Hiddenco', role: 'Engineer' }]);
  await reload(page);
  await expect(panel(page)).toHaveCount(0);
  expect(await seen(page)).toBe(before);

  await page.evaluate(() => {
    sessionStorage.removeItem('e2e-hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(panel(page).getByRole('listitem').filter({ hasText: 'Hiddenco, Engineer' })).toBeVisible();
  await expect(panel(page)).toHaveAttribute('data-enter', 'true');
  expect(await seen(page)).not.toBe(before);
});

test('with reduced motion the panel appears without animating', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openToday(page);
  await mail([{ id: 'wn-calm', subject: 'Thanks for applying', kind: 'received', company: 'Calmco', role: 'Writer' }]);
  await reload(page);
  const news = panel(page);
  await expect(news.getByRole('listitem').filter({ hasText: 'Calmco, Writer' })).toBeVisible();
  expect(await animation(news)).toBe('none');
  expect(await animation(news.getByRole('listitem').first())).toBe('none');
  expect(await news.evaluate((node) => getComputedStyle(node).opacity)).toBe('1');
});
