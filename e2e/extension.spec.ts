/// <reference types="chrome" />
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import { expect, pullAllChanges, showLocalJobs, test, turnOnSync } from './fixtures';
import { seedJob, seedMutation } from './seed';

const formOrigin = 'https://apply.jobfill.test';

/** A realistic application form: one profile value, one saved answer, one pre-filled field, one labelled upload. */
const applicationForm = `<!doctype html>
<html lang="en"><body>
<form id="application" onsubmit="event.preventDefault(); window.__submitted = true">
  <div><label for="first_name">First name</label><input id="first_name" autocomplete="given-name"></div>
  <div><label for="last_name">Last name</label><input id="last_name" autocomplete="family-name"></div>
  <div><label for="email">Email address</label><input id="email" type="email" autocomplete="email"></div>
  <div style="height: 1500px"></div>
  <div><label for="phone">Phone</label><input id="phone" type="tel" autocomplete="tel"></div>
  <div><label for="city">City</label><input id="city" value="Hamburg"></div>
  <div><label for="heard">How did you hear about us?</label><input id="heard"></div>
  <div><label for="resume">Resume/CV</label><input id="resume" type="file"></div>
  <button type="submit">Submit application</button>
</form>
</body></html>`;

/** Exactly one file input with no label, the field Jobfill cannot safely guess. */
const ambiguousUploadForm = `<!doctype html>
<html lang="en"><body>
<form id="application" onsubmit="event.preventDefault(); window.__submitted = true">
  <div><label for="first_name">First name</label><input id="first_name" autocomplete="given-name"></div>
  <div><label for="last_name">Last name</label><input id="last_name" autocomplete="family-name"></div>
  <div><label for="email">Email address</label><input id="email" type="email" autocomplete="email"></div>
  <div><input id="upload" type="file"></div>
  <button type="submit">Submit application</button>
</form>
</body></html>`;

const profile = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', city: 'Berlin' };
const resume = { name: 'cv.pdf', type: 'application/pdf', size: 8, dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' };
const savedAnswer = { id: 'hear', question: 'How did you hear about us?', answer: 'LinkedIn', updatedAt: 0 };

/** Closed shadow roots are invisible to locators; CDP can still read and point at their controls. */
interface CdpNode {
  nodeId: number;
  attributes?: string[];
  children?: CdpNode[];
  shadowRoots?: CdpNode[];
}

interface UiPoint {
  x: number;
  y: number;
  name: string;
}

async function extensionWorker(context: BrowserContext, extensionId: string) {
  const worker = context.serviceWorkers().find((w) => new URL(w.url()).host === extensionId)
    ?? await context.waitForEvent('serviceworker');
  return worker;
}

async function seedStorage(context: BrowserContext, extensionId: string, data: Record<string, unknown>) {
  const worker = await extensionWorker(context, extensionId);
  await worker.evaluate(async (value) => {
    await chrome.storage.local.set(value);
  }, data);
}

async function openForm(context: BrowserContext, extensionId: string, html: string, data: Record<string, unknown>) {
  await seedStorage(context, extensionId, data);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: formOrigin });
  const page = await context.newPage();
  await page.route(`${formOrigin}/**`, (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(`${formOrigin}/application`);
  await expect(page.locator('[data-jobfill-ui]').first()).toBeAttached();
  // The side tab is gone: the panel appears only when the extension asks the page to open it.
  const cdp = await context.newCDPSession(page);
  await expect.poll(() => panelTabShown(cdp)).toBe(false);
  await cdp.detach();
  return page;
}

/** The tab Chrome shows this page in, as the extension worker sees it. page.route keeps the URL real. */
async function extensionTabId(context: BrowserContext, extensionId: string, page: Page): Promise<number> {
  const worker = await extensionWorker(context, extensionId);
  const url = page.url();
  const tabId = await worker.evaluate(async (target) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((tab) => tab.url === target || tab.pendingUrl === target)?.id;
  }, url);
  if (tabId == null) throw new Error(`The extension has no tab for ${url}`);
  return tabId;
}

/** Opens the panel the way the extension's own pages do: one worker message to the tab's top frame. */
async function openPanel(context: BrowserContext, extensionId: string, page: Page) {
  const worker = await extensionWorker(context, extensionId);
  const tabId = await extensionTabId(context, extensionId, page);
  await worker.evaluate(async (id) => {
    await chrome.tabs.sendMessage(id, { type: 'open-panel' }, { frameId: 0 });
  }, tabId);
}

/** The vertical "Jobfill" tab used to be painted on every page; nothing fixed should sit there now. */
async function panelTabShown(cdp: CDPSession): Promise<boolean> {
  const [shown] = await callInRoots<boolean>(cdp, `function () {
    return [...this.querySelectorAll('.tab, [aria-label="Open Jobfill panel"]')].some((el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) >= 0.05;
    });
  }`);
  return Boolean(shown);
}

interface BrowserDownload {
  url: string;
  path: string;
  state: string;
}

/** Downloads Chrome recorded for this profile, read from the extension's own worker. */
async function browserDownloads(context: BrowserContext, extensionId: string): Promise<BrowserDownload[]> {
  const worker = await extensionWorker(context, extensionId);
  return worker.evaluate(async () => (await chrome.downloads.search({})).map((item) => ({
    url: item.url,
    path: item.filename,
    state: item.state,
  })));
}

/** Waits for a finished download whose original URL contains this fragment. */
async function waitForDownload(
  context: BrowserContext, extensionId: string, urlFragment: string,
): Promise<BrowserDownload> {
  let found: BrowserDownload | undefined;
  await expect.poll(async () => {
    found = (await browserDownloads(context, extensionId))
      .find((item) => item.url.includes(urlFragment) && item.state === 'complete');
    return Boolean(found);
  }, { timeout: 20_000 }).toBe(true);
  return found!;
}

/** Clicks Export CSV and returns the file the browser saved. */
async function exportedCsv(page: Page): Promise<{ name: string; text: string }> {
  const [file] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  const path = await file.path();
  if (!path) throw new Error('The CSV export has no downloaded file');
  return { name: file.suggestedFilename(), text: await readFile(path, 'utf8') };
}

/** Adds a job through the dashboard drawer, filling only the fields the caller gives. */
async function addJob(
  page: Page,
  job: { company: string; title: string; url?: string; location?: string; notes?: string },
) {
  await page.getByRole('button', { name: 'Add job' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add a job' });
  if (job.url) await drawer.getByLabel('Link to the posting').fill(job.url);
  await drawer.getByLabel('Company').fill(job.company);
  await drawer.getByLabel('Role').fill(job.title);
  if (job.location) await drawer.getByLabel('Location').fill(job.location);
  if (job.notes) await drawer.getByLabel('Notes').fill(job.notes);
  await drawer.getByRole('button', { name: 'Add job' }).click();
  await expect(drawer).toBeHidden();
}

/** Makes the tab the popup reads as "this page", as clicking the tab would. */
async function activateTab(context: BrowserContext, extensionId: string, page: Page) {
  const worker = await extensionWorker(context, extensionId);
  const url = page.url();
  await worker.evaluate(async (target) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === target || candidate.pendingUrl === target);
    if (tab?.id != null) await chrome.tabs.update(tab.id, { active: true });
  }, url);
}

interface ActionPopup {
  /** Runs an expression in the popup and returns its value. */
  inspect: <T>(expression: string) => Promise<T>;
  click: (label: string) => Promise<void>;
  screenshot: (path: string) => Promise<void>;
  /** Whether Chrome still has the popup target, so a self-closed popup can be told apart from one stuck open. */
  isOpen: () => Promise<boolean>;
  close: () => Promise<void>;
}

/**
 * Chrome's real toolbar popup. Playwright does not attach to the popup target, so it is
 * driven over the browser's CDP connection: same bundle, same tab and message APIs.
 */
async function openActionPopup(context: BrowserContext, extensionId: string): Promise<ActionPopup> {
  const worker = await extensionWorker(context, extensionId);
  const browserCdp = await context.browser()!.newBrowserCDPSession();
  let sessionId = '';
  let targetId = '';
  let nextId = 0;
  const pending = new Map<number, (reply: { result?: unknown; error?: { message?: string } }) => void>();
  browserCdp.on('Target.receivedMessageFromTarget', ({ sessionId: from, message }) => {
    if (from !== sessionId) return;
    const reply = JSON.parse(message) as { id?: number; result?: unknown; error?: { message?: string } };
    if (reply.id != null) pending.get(reply.id)?.(reply);
  });
  const call = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    const id = ++nextId;
    const reply = new Promise<{ result?: unknown; error?: { message?: string } }>((resolve) => pending.set(id, resolve));
    await browserCdp.send('Target.sendMessageToTarget', {
      sessionId, message: JSON.stringify({ id, method, params }),
    });
    const settled = await reply;
    if (settled.error) throw new Error(settled.error.message);
    return settled.result as T;
  };
  const inspect = async <T>(expression: string) => {
    const result = await call<{ result?: { value?: T } }>('Runtime.evaluate', { expression, returnByValue: true });
    return result.result?.value as T;
  };

  await worker.evaluate(() => chrome.action.openPopup());
  await expect.poll(async () => {
    targetId = (await browserCdp.send('Target.getTargets')).targetInfos
      .find((target) => target.url === `chrome-extension://${extensionId}/popup.html`)?.targetId ?? '';
    return Boolean(targetId);
  }, { timeout: 15_000 }).toBe(true);
  ({ sessionId } = await browserCdp.send('Target.attachToTarget', { targetId, flatten: false }));
  await call('Runtime.enable');

  return {
    inspect,
    async click(label) {
      // React's click handler is what the owner's own click runs; the popup opens no dialog for it.
      await inspect(`(() => {
        const button = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === ${JSON.stringify(label)});
        if (!button) throw new Error('No popup button ${label}');
        button.click();
      })()`);
    },
    async screenshot(path) {
      const { data } = await call<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, Buffer.from(data, 'base64'));
    },
    async isOpen() {
      const { targetInfos } = await browserCdp.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
      return targetInfos.some((target) => target.targetId === targetId);
    },
    async close() {
      await browserCdp.send('Target.closeTarget', { targetId }).catch(() => undefined);
      await browserCdp.detach().catch(() => undefined);
    },
  };
}

/** Object ids of every closed shadow root the extension added to this page. */
async function jobfillRoots(cdp: CDPSession): Promise<string[]> {
  const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as unknown as { root: CdpNode };
  const roots: string[] = [];
  const visit = async (node: CdpNode) => {
    if (node.attributes?.includes('data-jobfill-ui')) {
      for (const shadow of node.shadowRoots ?? []) {
        const { object } = await cdp.send('DOM.resolveNode', { nodeId: shadow.nodeId });
        if (object.objectId) roots.push(object.objectId);
      }
    }
    for (const child of node.children ?? []) await visit(child);
  };
  await visit(root);
  return roots;
}

async function callInRoots<T>(cdp: CDPSession, declaration: string, args: { value: unknown }[] = []): Promise<T[]> {
  const values: T[] = [];
  for (const objectId of await jobfillRoots(cdp)) {
    try {
      const { result } = await cdp.send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: declaration,
        arguments: args,
        returnByValue: true,
      });
      if (result.value !== undefined && result.value !== null) values.push(result.value as T);
    } catch {
      // The panel re-renders on storage changes; a detached root is retried by the next poll.
    }
  }
  return values;
}

/** All text the extension currently shows in its panel, toast or confirmation, without CSS. */
async function uiText(cdp: CDPSession): Promise<string> {
  const texts = await callInRoots<string>(cdp, `function () {
    let text = this.textContent || '';
    for (const style of this.querySelectorAll('style')) text = text.split(style.textContent || '').join('');
    return text.replace(/\\s+/g, ' ').trim();
  }`);
  return texts.join('\n');
}

async function findUi(cdp: CDPSession, opts: { name?: string; row?: string; exact?: boolean; selector?: string }) {
  const [point] = await callInRoots<UiPoint>(cdp, `function (opts) {
    const nameOf = (el) => ((el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim());
    const els = [...this.querySelectorAll(opts.selector || 'button, [role="button"], summary')];
    const el = els.find((e) => {
      const rect = e.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      const style = getComputedStyle(e);
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.05) return false;
      if (opts.name && (opts.exact ? nameOf(e) !== opts.name : !nameOf(e).includes(opts.name))) return false;
      if (opts.row && !((e.closest('li, .row') || e.parentElement)?.textContent || '').includes(opts.row)) return false;
      return true;
    });
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = el.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, name: nameOf(el) };
  }`, [{ value: opts }]);
  return point;
}

/** A real pointer click, so clipboard writes get a user gesture just as they would for the owner. */
async function clickUi(page: Page, cdp: CDPSession, opts: { name?: string; row?: string; exact?: boolean; selector?: string }) {
  let point: UiPoint | undefined;
  await expect.poll(async () => Boolean((point = await findUi(cdp, opts))), { timeout: 20_000 }).toBe(true);
  await page.mouse.click(point!.x, point!.y);
}

function uploadedNames(page: Page) {
  return page.locator('#upload').evaluate((el) => Array.from((el as HTMLInputElement).files ?? []).map((file) => file.name));
}

test('with sync off, the dashboard has no links to a server', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await expect(dashboard.getByRole('heading', { name: 'Applications', exact: true })).toBeVisible();
  await expect(dashboard.getByRole('heading', { name: 'No applications yet' })).toBeVisible();
  await expect(dashboard.getByRole('button', { name: 'Add job' })).toBeVisible();
  await expect(dashboard.getByRole('button', { name: /Open jobs board|Open Today/ })).toHaveCount(0);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByRole('button', { name: 'Open dashboard' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Open jobs board' })).toHaveCount(0);
});

test('turning on sync pulls the job that is already on the server', async ({ context, extensionId, server, token }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await turnOnSync(dashboard, server, token);

  await showLocalJobs(dashboard);
  await expect(dashboard.getByText(seedJob.company)).toBeVisible();
  await expect(dashboard.getByText(seedJob.title)).toBeVisible();
});

test('with sync on, the dashboard and popup open the jobs board on the server', async ({ context, extensionId, server, token }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await turnOnSync(dashboard, server, token);
  await dashboard.getByRole('link', { name: /Applications/ }).click();
  await expect(dashboard.getByRole('button', { name: 'Open Today' })).toBeVisible();
  // Park the pointer off the rail and let the 120ms nav colour finish fading before the capture.
  await dashboard.mouse.move(640, 500);
  await dashboard.waitForTimeout(150);
  await dashboard.screenshot({ path: 'e2e/output/extension/dashboard.png' });

  const [fromDashboard] = await Promise.all([
    context.waitForEvent('page'),
    dashboard.getByRole('button', { name: 'Open jobs board' }).click(),
  ]);
  await fromDashboard.waitForURL(`${server}/board`);
  await expect(fromDashboard.getByText(seedJob.company).first()).toBeVisible();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const [fromPopup] = await Promise.all([
    context.waitForEvent('page', (page) => page !== fromDashboard),
    popup.getByRole('button', { name: 'Open jobs board' }).click(),
  ]);
  await fromPopup.waitForURL(`${server}/board`);
});

test('a job added in the extension reaches the server', async ({ context, extensionId, server, token }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await turnOnSync(dashboard, server, token);
  await showLocalJobs(dashboard);

  await dashboard.getByRole('button', { name: 'Add job' }).click();
  const drawer = dashboard.getByRole('dialog', { name: 'Add a job' });
  await drawer.getByLabel('Company').fill('Extension Company');
  await drawer.getByLabel('Role').fill('Extension Engineer');
  await drawer.getByRole('button', { name: 'Add job' }).click();
  await expect(drawer).toBeHidden();

  await expect.poll(async () => {
    const changes = await pullAllChanges(server, token);
    return changes.find((change) => change.job?.company === 'Extension Company')?.job?.title;
  }).toBe('Extension Engineer');
});

test('a committed sync write reaches an open event stream', async ({ server, token }) => {
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
  try {
    const response = await fetch(`${server}/api/events`, { signal });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Expected an event stream');
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(': connected\n\n');

    const write = await fetch(`${server}/api/sync`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(seedMutation()),
      signal,
    });
    expect(write.status).toBe(200);
    expect(decoder.decode((await reader.read()).value)).toBe('data: changed\n\n');
  } finally {
    abort.abort();
  }
});

test('profile edits survive immediately switching dashboard sections', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await dashboard.getByRole('link', { name: 'Set up your profile' }).click();
  const firstName = dashboard.getByLabel('First name (Vorname)');
  await firstName.fill('Alex');
  // Leave and come back within one task, so the page remounts before the store hook has seen the save.
  await dashboard.evaluate(
    () => new Promise<void>((done) => {
      location.hash = 'applications';
      setTimeout(() => { location.hash = 'profile'; done(); }, 0);
    }),
  );
  await expect(firstName).toHaveValue('Alex', { timeout: 2000 });
  await dashboard.getByLabel('Last name (Nachname)').fill('Smith');
  await expect.poll(() => dashboard.evaluate(() => chrome.storage.local.get('profile'))).toMatchObject({
    profile: { firstName: 'Alex', lastName: 'Smith' },
  });
});

test('a restored profile with null or numeric values keeps the number as text', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await dashboard.evaluate(() => chrome.storage.local.set({ profile: { phone: 4915112345678, city: null, firstName: ' ' } }));
  await dashboard.reload();
  await expect(dashboard.getByRole('heading', { name: 'No applications yet' })).toBeVisible();
  // The phone number is real data, so the profile isn't empty.
  await expect(dashboard.getByRole('link', { name: 'Set up your profile' })).toHaveCount(0);
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#profile`);
  await expect(dashboard.getByLabel('Phone (Telefon)')).toHaveValue('4915112345678');
  await expect(dashboard.getByLabel('City (Ort)')).toHaveValue('');
});

test('a profile field saved elsewhere while Profile is open survives later edits there', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#profile`);
  await dashboard.getByLabel('First name (Vorname)').fill('Alex');
  await expect(dashboard.getByText('Saved', { exact: true })).toBeVisible();

  // The side panel on a job site writes one field the same way, from another page.
  const jobSite = await context.newPage();
  await jobSite.goto(`chrome-extension://${extensionId}/popup.html`);
  await jobSite.evaluate(async () => {
    const { profile } = await chrome.storage.local.get('profile');
    await chrome.storage.local.set({ profile: { ...(profile as object), city: 'Berlin' } });
  });

  await expect(dashboard.getByLabel('City (Ort)')).toHaveValue('Berlin');
  await dashboard.getByLabel('Last name (Nachname)').fill('Smith');
  await expect.poll(() => dashboard.evaluate(() => chrome.storage.local.get('profile'))).toEqual({
    profile: { firstName: 'Alex', lastName: 'Smith', city: 'Berlin' },
  });
});

test('restoring a backup file replaces answers and settings but keeps when this browser last backed up', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#settings`);
  await dashboard.evaluate(() => chrome.storage.local.set({
    profile: { firstName: 'Old' },
    answers: [{ id: 'old', question: 'Old question', answer: 'Old answer', updatedAt: 1 }],
    settings: { dailyGoal: 5, lastBackupAt: 1_700_000_000_000 },
  }));
  const job = {
    id: 'e2e-restored-job', company: 'Restore Company', title: 'Restored Engineer', location: '', url: '', urlKey: '',
    source: 'e2e', status: 'applied', appliedAt: 5, createdAt: 1, updatedAt: 5, notes: '', history: [{ status: 'applied', at: 5 }],
  };
  const backup = {
    format: 'jobfill-backup', version: 1, exportedAt: '2026-01-01T00:00:00.000Z',
    profile: { firstName: 'Lena', city: 'Berlin' }, resume: null, coverLetter: null,
    answers: [{ id: 'r1', question: 'Notice period', answer: '3 months', updatedAt: 2 }],
    applications: [job],
    settings: { dailyGoal: 9, lastBackupAt: 1 },
  };

  dashboard.once('dialog', (dialog) => void dialog.accept());
  await dashboard.getByLabel('Restore from backup').setInputFiles({
    name: 'jobfill-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(dashboard.getByText('Restored 1 applications and 1 saved answers.')).toBeVisible();

  const stored = await dashboard.evaluate(() => chrome.storage.local.get(['profile', 'answers', 'applications', 'settings']));
  expect(stored).toMatchObject({
    profile: { firstName: 'Lena', city: 'Berlin' },
    answers: backup.answers,
    applications: [job],
    settings: { dailyGoal: 9, lastBackupAt: 1_700_000_000_000 },
  });
  await dashboard.getByRole('link', { name: /Saved answers/ }).click();
  await expect(dashboard.getByRole('textbox', { name: 'Answer' })).toHaveValue('3 months');
});

test('answers and settings saved from different pages at once all keep their changes', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#answers`);
  await dashboard.evaluate(() => chrome.storage.local.set({
    answers: [{ id: 'a', question: 'Notice period', answer: '1 month', updatedAt: 1 }],
  }));
  await expect(dashboard.getByRole('textbox', { name: 'Answer' })).toHaveValue('1 month');
  // Held as an element: the answer saved meanwhile adds a second Answer box to the list.
  const answer = (await dashboard.getByRole('textbox', { name: 'Answer' }).elementHandle())!;
  await answer.fill('3 months');

  // The side panel on a job site saves an answer with the same message, from another page.
  const other = await context.newPage();
  await other.goto(`chrome-extension://${extensionId}/popup.html`);
  await Promise.all([
    other.evaluate(() => chrome.runtime.sendMessage({
      type: 'edit-answer', edit: { kind: 'set', id: 'b', question: 'Salary expectation', answer: '60k' },
    })),
    answer.evaluate((el: HTMLElement) => el.blur()),
  ]);
  await expect.poll(async () => {
    const { answers } = await dashboard.evaluate(() => chrome.storage.local.get('answers'));
    return (answers as { question: string; answer: string }[]).map(({ question, answer }) => `${question}: ${answer}`).sort();
  }).toEqual(['Notice period: 3 months', 'Salary expectation: 60k']);

  await dashboard.getByRole('link', { name: /Backup and settings/ }).click();
  const weekly = dashboard.getByLabel(/Save a backup every week/);
  const enabled = other.getByRole('switch');
  // Clicked without the pointer: two pointer clicks on one page race to scroll and can miss. The boxes show the
  // stored setting, so they flip once the save lands rather than on the click.
  const click = (el: HTMLElement) => el.click();
  await Promise.all([
    dashboard.getByRole('button', { name: 'Export backup' }).evaluate(click),
    weekly.evaluate(click),
    enabled.evaluate(click),
  ]);
  await expect(weekly).not.toBeChecked();
  await expect(enabled).not.toBeChecked();
  await expect.poll(() => dashboard.evaluate(() => chrome.storage.local.get('settings'))).toMatchObject({
    settings: { autoBackup: false, enabled: false, lastBackupAt: expect.any(Number) },
  });
  await expect(dashboard.getByText(/Last backup:/)).toBeVisible();
});

test('the applications list finds a job by a part of its posting URL', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await addJob(dashboard, {
    company: 'URLco',
    title: 'Backend Engineer',
    location: 'Remote',
    url: 'https://boards.example.com/urlco/req-8842',
  });
  await addJob(dashboard, { company: 'Plainco', title: 'Support Engineer' });
  await dashboard.getByRole('button', { name: 'List' }).click();
  await expect(dashboard.getByText('2 applications', { exact: true })).toBeVisible();

  // req-8842 is only in the posting URL, not in the company, role, location or notes.
  await dashboard.getByLabel('Search applications').fill('req-8842');
  await expect(dashboard.getByText('1 of 2 applications', { exact: true })).toBeVisible();
  await expect(dashboard.getByRole('button', { name: 'URLco', exact: true })).toBeVisible();
  await expect(dashboard.getByRole('button', { name: 'Plainco', exact: true })).toHaveCount(0);
  await expect(dashboard.getByRole('link', { name: 'Open posting for URLco' }))
    .toHaveAttribute('href', 'https://boards.example.com/urlco/req-8842');
  await expect(dashboard.getByRole('row', { name: /URLco/ })).toContainText('Remote');

  // A URL search is still a text search: an address no job has finds nothing.
  await dashboard.getByLabel('Search applications').fill('nothing.example.com');
  await expect(dashboard.getByText('0 of 2 applications', { exact: true })).toBeVisible();
  await expect(dashboard.getByText('No applications match.')).toBeVisible();
});

test('a job shows its location and last activity, and copying its posting URL confirms', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await addJob(dashboard, {
    company: 'Copyco',
    title: 'Data Engineer',
    location: 'Berlin',
    url: 'https://boards.example.com/copyco/req-7',
  });
  await dashboard.getByRole('button', { name: 'List' }).click();

  const row = dashboard.getByRole('row', { name: /Copyco/ });
  await expect(row.getByRole('cell').nth(3)).toHaveText('Berlin');
  await expect(row.getByRole('cell').nth(6)).toHaveText('Today');
  await expect(dashboard.getByText(/Last activity is when you last saved or moved a job/)).toBeVisible();

  // Copying confirms on the row itself.
  await dashboard.getByRole('button', { name: 'Copy posting URL for Copyco' }).click();
  await expect(dashboard.getByRole('button', { name: 'Copy posting URL for Copyco' })).toHaveText('Copied');

  // The detail view shows the same location and last activity, and offers the posting both ways.
  await dashboard.getByRole('button', { name: 'Copyco', exact: true }).click();
  const drawer = dashboard.getByRole('dialog', { name: 'Copyco' });
  await expect(drawer.getByLabel('Location')).toHaveValue('Berlin');
  await expect(drawer.getByText(/Last activity today\. It changes when you save this/)).toBeVisible();
  const posting = drawer.getByRole('link', { name: 'Open posting' });
  await expect(posting).toHaveAttribute('href', 'https://boards.example.com/copyco/req-7');
  await expect(posting).toHaveAttribute('target', '_blank');
  await drawer.getByRole('button', { name: 'Copy URL' }).click();
  await expect(drawer.getByRole('button', { name: 'Copied' })).toBeVisible();
});

test('Export CSV downloads exactly the filtered applications and names the active filter', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await addJob(dashboard, {
    company: 'Filterco, GmbH',
    title: 'Platform Engineer',
    location: 'Berlin',
    url: 'https://boards.example.com/filterco/req-1001',
    notes: 'Said "hi"',
  });
  // The second match keeps every optional field empty: no location, URL, source or notes.
  await addJob(dashboard, { company: 'Filterco Labs', title: 'Designer' });
  await addJob(dashboard, { company: 'Other Corp', title: 'Analyst' });
  await dashboard.getByRole('button', { name: 'List' }).click();

  await dashboard.getByLabel('Search applications').fill('Filterco');
  await expect(dashboard.getByText('2 of 3 applications', { exact: true })).toBeVisible();

  const filtered = await exportedCsv(dashboard);
  expect(filtered.name).toBe('jobfill-applications-filtered.csv');
  await expect(dashboard.getByText(/Exported 2 applications matching search “Filterco”\./)).toBeVisible();

  const lines = filtered.text.split('\r\n');
  expect(lines[0]).toBe('Company,Title,Location,Status,Applied,Added,Source,URL,Notes');
  expect(lines).toHaveLength(3);
  expect(filtered.text).not.toContain('Other Corp');
  // A comma in the company and quotes in the notes are escaped, not dropped.
  const quoted = lines.find((line) => line.startsWith('"Filterco, GmbH"'));
  expect(quoted).toContain('Platform Engineer,Berlin,Applied');
  expect(quoted).toContain('https://boards.example.com/filterco/req-1001');
  expect(quoted).toContain('"Said ""hi"""');
  const plain = lines.find((line) => line.startsWith('Filterco Labs,'))!.split(',');
  expect(plain).toHaveLength(9);
  expect(plain[2]).toBe('');
  expect(plain[3]).toBe('Applied');
  expect(plain[6]).toBe('');
  expect(plain[7]).toBe('');
  expect(plain[8]).toBe('');

  // Without a filter the file holds every application and keeps the plain name.
  await dashboard.getByLabel('Search applications').fill('');
  await expect(dashboard.getByText('3 applications', { exact: true })).toBeVisible();
  const all = await exportedCsv(dashboard);
  expect(all.name).toBe('jobfill-applications.csv');
  expect(all.text.split('\r\n')).toHaveLength(4);
});

test('stored documents download from settings one at a time and all at once', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await dashboard.evaluate(() => chrome.storage.local.set({
    resume: { name: 'ada-cv.pdf', type: 'application/pdf', size: 9, dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' },
    coverLetter: {
      name: 'ada-cover-letter.txt', type: 'text/plain', size: 10, dataUrl: 'data:text/plain,Dear%20team',
    },
  }));
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#settings`);
  await expect(dashboard.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await expect(dashboard.getByText('ada-cv.pdf')).toBeVisible();
  await expect(dashboard.getByText('ada-cover-letter.txt')).toBeVisible();

  // One file at a time: each control downloads its own document under the name it is stored with.
  await dashboard.getByRole('button', { name: 'Download', exact: true }).first().click();
  const resume = await waitForDownload(context, extensionId, 'data:application/pdf');
  expect((await readFile(resume.path)).toString()).toContain('%PDF-1.4');
  await expect(dashboard.getByText('Downloading resume: ada-cv.pdf.')).toBeVisible();

  // All at once starts both files, including the résumé a second time.
  await dashboard.getByRole('button', { name: 'Download all (2)' }).click();
  const letter = await waitForDownload(context, extensionId, 'data:text/plain');
  expect(await readFile(letter.path, 'utf8')).toContain('Dear team');
  await expect(dashboard.getByText('Started 2 downloads.')).toBeVisible();
  await expect.poll(async () => (await browserDownloads(context, extensionId))
    .filter((item) => item.url.includes('data:application/pdf') && item.state === 'complete')).toHaveLength(2);
});

test('the panel opens from a worker message and no tab is painted on the page', async ({ context, extensionId }) => {
  const page = await openForm(context, extensionId, applicationForm, { profile, answers: [savedAnswer], resume });
  const cdp = await context.newCDPSession(page);

  // A second form page proves the message is routed to the tab it names.
  const other = await context.newPage();
  await other.route(`${formOrigin}/**`, (route) => route.fulfill({ contentType: 'text/html', body: applicationForm }));
  await other.goto(`${formOrigin}/second`);
  await expect(other.locator('[data-jobfill-ui]').first()).toBeAttached();
  const otherCdp = await context.newCDPSession(other);

  // Nothing opens on its own, and nothing fixed sits on the page waiting to be clicked.
  expect(await panelTabShown(cdp)).toBe(false);
  expect(await findUi(cdp, { name: 'Fill empty fields' })).toBeUndefined();

  await openPanel(context, extensionId, page);

  // One message to the top frame is enough, and opening still paints no tab.
  await expect.poll(() => uiText(cdp), { timeout: 20_000 }).toContain('Email address');
  await expect.poll(() => findUi(cdp, { name: 'Close panel' })).toBeDefined();
  expect(await panelTabShown(cdp)).toBe(false);
  expect(await findUi(otherCdp, { name: 'Fill empty fields' })).toBeUndefined();
  // Let the panel's 200ms entrance finish so the capture is the settled surface.
  await page.waitForTimeout(250);
  await page.screenshot({ path: 'e2e/output/extension/panel.png' });
});

test('the real toolbar popup opens the panel on the page and renders at 340px', async ({ context, extensionId }) => {
  const page = await openForm(context, extensionId, applicationForm, { profile, answers: [savedAnswer], resume });
  const cdp = await context.newCDPSession(page);
  await activateTab(context, extensionId, page);
  const popup = await openActionPopup(context, extensionId);
  try {
    await expect.poll(async () => popup.inspect<string>('document.body.innerText'))
      .toContain('Open panel');
    await expect.poll(async () => popup.inspect<string>('document.body.innerText'))
      .toContain('apply.jobfill.test');
    await expect.poll(async () => popup.inspect<string>('document.body.innerText'))
      .toContain('Not tracked yet');
    const size = await popup.inspect<{ width: number; height: number; body: string }>(
      '({ width: innerWidth, height: innerHeight, body: getComputedStyle(document.body).width })',
    );
    expect(size).toMatchObject({ width: 340, body: '340px' });
    expect(size.height).toBeGreaterThan(200);
    await popup.screenshot('e2e/output/extension/popup-340.png');
    // The file itself is 340 wide, so a regression in the popup shell is visible in the pixels.
    const png = await readFile('e2e/output/extension/popup-340.png');
    expect(png.readUInt32BE(16)).toBe(340);

    // The popup asks the page's top frame to open the panel, then closes itself.
    await popup.click('Open panel');
    await expect.poll(() => findUi(cdp, { name: 'Close panel' })).toBeDefined();
    await expect.poll(() => uiText(cdp)).toContain('Email address');
    await expect.poll(() => popup.isOpen()).toBe(false);
    expect(await panelTabShown(cdp)).toBe(false);
  } finally {
    await popup.close();
  }
});

test('copying a profile value and a saved answer puts the displayed text on the clipboard', async ({ context, extensionId }) => {
  const page = await openForm(context, extensionId, applicationForm, { profile, answers: [savedAnswer], resume });
  const cdp = await context.newCDPSession(page);
  await openPanel(context, extensionId, page);
  await expect.poll(() => uiText(cdp)).toContain('Email address');

  await clickUi(page, cdp, { name: 'Copy', row: 'Email address' });
  await expect.poll(() => uiText(cdp)).toContain('Copied Email address');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('ada@example.com');
  // Copy reads Jobfill's own value; it never writes to the form.
  await expect(page.locator('#email')).toHaveValue('');

  await clickUi(page, cdp, { name: 'Copy', row: 'How did you hear about us?' });
  await expect.poll(() => uiText(cdp)).toContain('Copied How did you hear about us?');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('LinkedIn');
  await expect(page.locator('#heard')).toHaveValue('');
});

test('Go to field focuses and reveals a missing field', async ({ context, extensionId }) => {
  const page = await openForm(context, extensionId, applicationForm, { profile, answers: [savedAnswer], resume });
  const cdp = await context.newCDPSession(page);
  await openPanel(context, extensionId, page);
  await expect.poll(() => uiText(cdp)).toContain('Phone');

  // The phone field starts 1500px below the fold and has no saved value, so it is a missing row.
  await clickUi(page, cdp, { name: 'Go to field', row: 'Phone' });
  await expect(page.locator('#phone')).toBeFocused();
  await expect.poll(() => page.locator('#phone').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  })).toBe(true);
  await expect(page.locator('#phone')).toHaveValue('');
});

test('Last fill lists the changed fields and sources, and keeps the report out of storage', async ({ context, extensionId }) => {
  const page = await openForm(context, extensionId, applicationForm, { profile, answers: [savedAnswer], resume });
  const cdp = await context.newCDPSession(page);
  await openPanel(context, extensionId, page);
  await clickUi(page, cdp, { name: 'Fill empty fields' });
  await expect.poll(() => uiText(cdp)).toContain('Last fill');

  // Last fill may be a collapsed disclosure; opening it is part of the flow under test.
  const lastFill = await findUi(cdp, { name: 'Last fill' });
  if (lastFill) await page.mouse.click(lastFill.x, lastFill.y);
  await expect.poll(() => uiText(cdp)).toContain('Profile: Email');

  const summary = await uiText(cdp);
  expect(summary).toContain('Email address');
  expect(summary).toContain('Profile: Email');
  expect(summary).toContain('Saved answer');
  expect(summary).toContain('LinkedIn');
  // The pre-filled city is reported as left alone, not as changed.
  expect(summary).toContain('City');
  expect(summary).toMatch(/already/i);

  await expect(page.locator('#email')).toHaveValue('ada@example.com');
  await expect(page.locator('#heard')).toHaveValue('LinkedIn');
  await expect(page.locator('#city')).toHaveValue('Hamburg');
  // A labelled résumé field still attaches without asking; only the ambiguous upload is gated.
  await expect.poll(() => page.locator('#resume').evaluate((el) => Array.from((el as HTMLInputElement).files ?? []).map((file) => file.name))).toEqual(['cv.pdf']);

  const worker = await extensionWorker(context, extensionId);
  const keys = await worker.evaluate(async () => Object.keys(await chrome.storage.local.get(null)));
  expect(keys.filter((key) => !['profile', 'answers', 'resume', 'applications'].includes(key))).toEqual([]);
  const sessionKeys = await worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
  expect(sessionKeys).toEqual([]);
});

test('an ambiguous upload stays empty until Attach, and Skip leaves it empty without submitting', async ({ context, extensionId }) => {
  const page = await openForm(context, extensionId, ambiguousUploadForm, {
    profile: { firstName: profile.firstName, lastName: profile.lastName, email: profile.email },
    resume,
  });
  const cdp = await context.newCDPSession(page);
  const url = page.url();
  const submitted = () => page.evaluate(() => Boolean((window as unknown as { __submitted?: boolean }).__submitted));

  await openPanel(context, extensionId, page);
  await clickUi(page, cdp, { name: 'Fill empty fields' });
  await expect.poll(() => uiText(cdp)).toMatch(/Attach your r[eé]sum[eé]/i);
  expect(await uiText(cdp)).toContain('cv.pdf');
  expect(await uploadedNames(page)).toEqual([]);
  expect(await submitted()).toBe(false);
  expect(page.url()).toBe(url);

  await clickUi(page, cdp, { name: 'Attach' });
  await expect.poll(() => uploadedNames(page)).toEqual(['cv.pdf']);
  expect(await submitted()).toBe(false);
  expect(page.url()).toBe(url);

  // Skip is per field and not remembered: a fresh page asks again and leaves the input empty.
  await page.reload();
  await expect(page.locator('[data-jobfill-ui]').first()).toBeAttached();
  await openPanel(context, extensionId, page);
  await clickUi(page, cdp, { name: 'Fill empty fields' });
  await expect.poll(() => uiText(cdp)).toMatch(/Attach your r[eé]sum[eé]/i);
  expect(await uploadedNames(page)).toEqual([]);
  await expect(page.locator('#email')).toHaveValue('ada@example.com');
  await clickUi(page, cdp, { name: 'Skip' });
  await expect.poll(async () => Boolean(await findUi(cdp, { name: 'Attach' }))).toBe(false);
  expect(await uploadedNames(page)).toEqual([]);
  expect(await submitted()).toBe(false);
  expect(page.url()).toBe(url);
});

test('the dashboard switches sections with Alt+Shift+Digit and keeps focus visible', async ({ context, extensionId }) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html#applications`);
  await expect(dashboard.getByRole('heading', { level: 1, name: 'Applications' })).toBeVisible();

  await dashboard.keyboard.press('Alt+Shift+Digit2');

  await expect(dashboard.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
  expect(new URL(dashboard.url()).hash).toBe('#profile');
  const profileLink = dashboard.getByRole('link', { name: /Profile/ });
  await expect(profileLink).toBeFocused();
  // The shared :focus-visible ring stays visible for keyboard users.
  await expect.poll(() => profileLink.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');

  // Plain Alt+digit is the browser's own tab switch and must not move sections.
  await dashboard.keyboard.press('Alt+Digit3');
  await expect(dashboard.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();

  await dashboard.keyboard.press('Alt+Shift+Digit5');
  await expect(dashboard.getByRole('heading', { level: 1, name: 'Backup and settings' })).toBeVisible();
});

test('Undo fill restores the fields the fill changed and keeps a later hand edit', async ({ context, extensionId }) => {
  const page = await openForm(context, extensionId, applicationForm, { profile, answers: [savedAnswer], resume });
  const cdp = await context.newCDPSession(page);
  await openPanel(context, extensionId, page);

  await clickUi(page, cdp, { name: 'Fill empty fields' });
  await expect(page.locator('#first_name')).toHaveValue('Ada');
  await expect(page.locator('#email')).toHaveValue('ada@example.com');
  await expect(page.locator('#heard')).toHaveValue('LinkedIn');
  await expect.poll(() => page.locator('#resume').evaluate((el) => Array.from((el as HTMLInputElement).files ?? []).length)).toBe(1);

  // The panel covers the floating Undo button; close it first.
  await clickUi(page, cdp, { name: 'Close panel' });

  // An edit made after the fill is the owner's; Undo must leave it alone.
  await page.locator('#first_name').fill('Ada L.');

  await clickUi(page, cdp, { name: 'Undo fill' });

  await expect(page.locator('#last_name')).toHaveValue('');
  await expect(page.locator('#email')).toHaveValue('');
  await expect(page.locator('#heard')).toHaveValue('');
  await expect(page.locator('#first_name')).toHaveValue('Ada L.');
  await expect.poll(() => page.locator('#resume').evaluate((el) => Array.from((el as HTMLInputElement).files ?? []).length)).toBe(0);
});
