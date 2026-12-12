import { createElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Application } from '../src/lib/types';
import { DEFAULT_SETTINGS } from '../src/lib/types';
import type { SyncStatus } from '../src/lib/sync-client';

// No test renders the popup, the dashboard or the background yet, and sync.test.ts mocks a storage-only browser.
// These need tabs and a DOM, so they live apart.
const h = vi.hoisted(() => ({
  storage: new Map<string, unknown>(),
  create: vi.fn(async () => undefined), // the real tabs.create returns a promise, and the UI handles its rejection
  onMessage: undefined as undefined | ((msg: unknown, sender: unknown) => unknown),
  page: undefined as unknown,
}));
vi.mock('wxt/utils/define-background', () => ({ defineBackground: (main: () => void) => ({ main }) }));
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: structuredClone(h.storage.get(key)) }),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) h.storage.set(key, structuredClone(value));
        },
      },
      onChanged: { addListener: () => {}, removeListener: () => {} },
    },
    tabs: { create: h.create, query: async () => [{ id: 1 }], sendMessage: async () => h.page },
    runtime: {
      getURL: (path: string) => `chrome-extension://abc${path}`,
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (fn: typeof h.onMessage) => { h.onMessage = fn; } },
    },
    alarms: { create: async () => {}, get: async () => undefined, onAlarm: { addListener: () => {} } },
    commands: { onCommand: { addListener: () => {} } },
  },
}));

const server = 'https://jobs.example.com';
const token = 'x'.repeat(43);
const app: Application = {
  id: 'job-1', company: 'Acme', title: 'Developer', location: '', url: '', urlKey: '', source: 'Greenhouse',
  status: 'saved', createdAt: 1, updatedAt: 1, notes: '', history: [],
};
const status = (patch: Partial<SyncStatus> = {}): SyncStatus =>
  ({ url: server, enabled: true, pending: 0, pendingIds: [], ...patch });

function syncOn(queue: unknown[] = []) {
  h.storage.set('syncState', { url: server, token, generation: 'g', cursor: 0, queue });
}

let root: Root | undefined;
let container: HTMLElement;
async function render(element: ReturnType<typeof createElement>) {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root?.render(element));
  await act(async () => {});
}
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((el) => el.textContent === label);
const click = (label: string) => act(async () => button(label)?.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.storage.clear();
  h.create.mockReset();
  h.onMessage = undefined;
  h.page = { job: { company: 'Acme', title: 'Developer', source: 'Greenhouse' }, hasForm: true, existing: app };
  h.storage.set('applications', [app]);
  h.storage.set('settings', { ...DEFAULT_SETTINGS, enabled: true });
  vi.spyOn(window, 'close').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  vi.restoreAllMocks();
});

it('popup, sync on: opens the board and the saved job on the server', async () => {
  syncOn();
  const { Popup } = await import('../src/entrypoints/popup/Popup');
  await render(createElement(Popup));
  expect(button('Open dashboard')).toBeUndefined();
  await click('Open on your server');
  expect(h.create).toHaveBeenLastCalledWith({ url: `${server}/jobs/job-1` });
  await click('Open jobs board');
  expect(h.create).toHaveBeenLastCalledWith({ url: `${server}/board` });
});

it('popup, sync on: no job link while the job still has a change waiting, but the board link stays', async () => {
  syncOn([{ kind: 'status', id: 'job-1', status: 'applied', updatedAt: 2 }]);
  const { Popup } = await import('../src/entrypoints/popup/Popup');
  await render(createElement(Popup));
  expect(button('Open on your server')).toBeUndefined();
  expect(button('Open jobs board')).toBeDefined();
});

it('popup, sync off: keeps the extension dashboard and shows no server links', async () => {
  const { Popup } = await import('../src/entrypoints/popup/Popup');
  await render(createElement(Popup));
  expect(button('Open jobs board')).toBeUndefined();
  expect(button('Open on your server')).toBeUndefined();
  await click('Open dashboard');
  expect(h.create).toHaveBeenLastCalledWith({ url: 'chrome-extension://abc/dashboard.html#' });
});

it('popup, sync paused: keeps the extension dashboard', async () => {
  h.storage.set('syncState', { url: server, generation: 'g', cursor: 0, queue: [] });
  const { Popup } = await import('../src/entrypoints/popup/Popup');
  await render(createElement(Popup));
  expect(button('Open jobs board')).toBeUndefined();
  expect(button('Open dashboard')).toBeDefined();
});

async function applications(sync?: SyncStatus) {
  const { Applications } = await import('../src/entrypoints/dashboard/Applications');
  const data = { profile: {}, resume: null, coverLetter: null, answers: [], applications: [app], settings: DEFAULT_SETTINGS };
  return createElement(Applications, { data, sync });
}

it('applications, sync on: leads with the server block and collapses the local list', async () => {
  await render(await applications(status()));
  expect(container.textContent).toContain('Your jobs live on your Jobfill server');
  expect(container.querySelector('details.local-jobs')?.hasAttribute('open')).toBe(false);
  expect(container.querySelector('summary')?.textContent).toBe('Jobs saved in this browser');
  await click('Open jobs board');
  expect(h.create).toHaveBeenLastCalledWith({ url: `${server}/board` });
  await click('Open Today');
  expect(h.create).toHaveBeenLastCalledWith({ url: `${server}/` });
});

it('applications, sync on and server unreachable: expands the local list with a note', () => {
  const unreachable = status({ error: 'Couldn’t reach the server. Check the address and your connection.' });
  return applications(unreachable).then((element) => {
    const html = renderToStaticMarkup(element);
    expect(html).toMatch(/<details class="local-jobs" open=""/);
    expect(html).toContain('Couldn’t reach your server, so this is the copy saved in this browser.');
  });
});

it('applications, sync on with another error: stays collapsed', async () => {
  const html = renderToStaticMarkup(await applications(status({ error: 'The server rejected this token. Create a new device token and update sync.' })));
  expect(html).not.toMatch(/<details[^>]* open/);
  expect(html).not.toContain('copy saved in this browser');
});

it('applications, sync off: no server block, links or collapsed list', async () => {
  for (const sync of [undefined, status({ enabled: false, error: 'Couldn’t reach the server. Check the address and your connection.' })]) {
    const html = renderToStaticMarkup(await applications(sync));
    expect(html).not.toContain('Jobfill server');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Open jobs board');
    expect(html).toContain('class="btn primary"');
  }
});

async function openFromBackground(msg: unknown) {
  const background = (await import('../src/entrypoints/background')).default as unknown as { main: () => void };
  background.main();
  await h.onMessage?.(msg, {});
  await act(async () => {});
}

it('background: Dashboard actions open the board with sync on, but the profile stays in the extension', async () => {
  syncOn();
  await openFromBackground({ type: 'open-dashboard' });
  expect(h.create).toHaveBeenLastCalledWith({ url: `${server}/board` });
  await openFromBackground({ type: 'open-dashboard', tab: 'profile' });
  expect(h.create).toHaveBeenLastCalledWith({ url: 'chrome-extension://abc/dashboard.html#profile' });
});

it('background: Dashboard actions open the extension dashboard with sync off', async () => {
  await openFromBackground({ type: 'open-dashboard' });
  expect(h.create).toHaveBeenLastCalledWith({ url: 'chrome-extension://abc/dashboard.html#' });
});
