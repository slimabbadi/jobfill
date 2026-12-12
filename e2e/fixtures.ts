import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test as base } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

const extensionPath = new URL('../dist/chrome-mv3', import.meta.url).pathname;

interface Fixtures {
  /** A fresh browser profile with Jobfill loaded, so every test starts with no jobs and sync off. */
  context: BrowserContext;
  extensionId: string;
  server: string;
  token: string;
}

export const test = base.extend<Fixtures>({
  server: async ({}, use) => use(process.env.E2E_SERVER!),
  token: async ({}, use) => use(process.env.E2E_TOKEN!),

  context: async ({}, use) => {
    const profile = mkdtempSync(join(tmpdir(), 'jobfill-e2e-'));
    // Playwright's own Chromium (`pnpm exec playwright install chromium`), or the one in E2E_CHROMIUM.
    // Branded Chrome 137+ ignores --load-extension, so it is not an option.
    const executablePath = process.env.E2E_CHROMIUM || undefined;
    const context = await chromium.launchPersistentContext(profile, {
      ...(executablePath ? { executablePath } : { channel: 'chromium' }),
      headless: true,
      viewport: { width: 1280, height: 860 },
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, '--headless=new'],
    });
    try {
      await use(context);
    } finally {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    }
  },

  extensionId: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await use(new URL(worker.url()).host);
  },
});

export { expect };

/** From the dashboard, connects to the server and waits for the first sync to finish. */
export async function turnOnSync(page: Page, server: string, token: string) {
  await page.getByRole('link', { name: /Backup and settings/ }).click();
  await page.getByLabel('Server URL').fill(server);
  await page.getByLabel('Device token').fill(token);
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText('Connection works.')).toBeVisible();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByText(/Last synced/)).toBeVisible();
}

/** With sync on, the Applications page keeps this browser's copy of the jobs folded away. */
export async function showLocalJobs(page: Page) {
  await page.getByRole('link', { name: /Applications/ }).click();
  await page.getByText('Jobs saved in this browser').click();
}

/** One change on the sync feed, with only the fields the tests read. */
export interface FeedChange {
  kind: string;
  id?: string;
  job?: { id: string; company: string; title: string; status: string; history?: { status: string; at: number }[] };
}

/** Every change the server holds, following the feed's pages the way the extension does.
 *  The feed pages at 100 changes, and one run seeds more than that, so a single page is not the server's state. */
export async function pullAllChanges(server: string, token: string): Promise<FeedChange[]> {
  const changes: FeedChange[] = [];
  let cursor = 0;
  for (;;) {
    const response = await fetch(`${server}/api/sync?cursor=${cursor}`, { headers: { authorization: `Bearer ${token}` } });
    const page = await response.json() as { changes: FeedChange[]; cursor: number; more: boolean };
    changes.push(...page.changes);
    if (!page.more) return changes;
    if (page.cursor <= cursor) throw new Error('The sync feed did not advance between pages.');
    cursor = page.cursor;
  }
}
