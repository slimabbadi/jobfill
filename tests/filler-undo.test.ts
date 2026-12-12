import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  listener: null as null | ((msg: unknown) => unknown),
  cleanups: [] as (() => void)[],
  fillPage: vi.fn(async () => ({ filled: 1, needsYou: 0, fields: [] })),
  restoreFormState: vi.fn(() => ({ restored: 1, skipped: [] })),
  recordJob: vi.fn(async () => ({ title: 'Developer', company: 'Acme' })),
}));

vi.mock('wxt/utils/define-content-script', () => ({ defineContentScript: (config: unknown) => config }));
vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      onMessage: { addListener: (fn: typeof state.listener) => { state.listener = fn; } },
      sendMessage: vi.fn(async () => undefined),
      getURL: (path: string) => `chrome-extension://test${path}`,
    },
  },
}));
vi.mock('../src/lib/store', () => ({
  getAll: async () => ({
    profile: { firstName: 'Ada' }, answers: [], resume: null, coverLetter: null, applications: [],
    settings: { enabled: true, dailyGoal: 5, showFloatingButton: true, overwriteFilled: false, learnAnswers: false },
  }),
  getSettings: async () => ({ enabled: true, showFloatingButton: true, learnAnswers: false }),
  getApplications: async () => [],
  findApplication: () => undefined,
  recordJob: state.recordJob,
  learnAnswers: vi.fn(async () => 0),
  updateApplication: vi.fn(async () => undefined),
  onChange: () => () => {},
}));
vi.mock('../src/lib/fill', () => ({
  looksLikeApplication: () => true,
  fillPage: state.fillPage,
  captureAnswers: () => [],
  captureFormState: () => ({ fields: [], custom: [] }),
  restoreFormState: state.restoreFormState,
  describePage: () => [],
}));
vi.mock('../src/content/panel-loader', () => ({
  createPanelLoader: () => ({ setVisible: vi.fn(), refresh: vi.fn(), destroy: vi.fn(), isOpen: false, open: vi.fn(async () => {}) }),
}));

import content from '../src/entrypoints/content';

let shadow: ShadowRoot | null = null;
let navigation: EventTarget;

beforeEach(() => {
  vi.clearAllMocks();
  state.cleanups = [];
  document.body.replaceChildren();
  history.replaceState({}, '', '/start');
  navigation = new EventTarget();
  Object.defineProperty(window, 'navigation', { configurable: true, value: navigation });
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init: ShadowRootInit) {
    const root = attach.call(this, init);
    shadow = root;
    return root;
  });
});

afterEach(() => {
  for (const cleanup of state.cleanups.splice(0)) cleanup();
  Reflect.deleteProperty(window, 'navigation');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  shadow = null;
});

function start() {
  content.main({ onInvalidated: (fn: () => void) => state.cleanups.push(fn) } as never);
  if (!shadow) throw new Error('the filler did not create its UI');
  return shadow;
}

function undoButton(root: ShadowRoot): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>('.undo');
  if (!button) throw new Error('no undo button');
  return button;
}

async function fillOnce() {
  await state.listener?.({ type: 'fill' });
  expect(state.fillPage).toHaveBeenCalledOnce();
}

it('clears the undo on a SPA navigation', async () => {
  const root = start();
  await fillOnce();
  expect(undoButton(root).hidden).toBe(false);

  history.pushState({}, '', '/next');
  navigation.dispatchEvent(new Event('currententrychange'));

  expect(undoButton(root).hidden).toBe(true);
});

it('clears the undo on submit', async () => {
  const root = start();
  await fillOnce();
  expect(undoButton(root).hidden).toBe(false);

  await state.listener?.({ type: 'mark-applied' });

  expect(state.recordJob).toHaveBeenCalled();
  expect(undoButton(root).hidden).toBe(true);
});

it('removes the navigation listener when the content script is invalidated', async () => {
  const root = start();
  await fillOnce();
  const remove = vi.spyOn(navigation, 'removeEventListener');

  for (const cleanup of state.cleanups.splice(0)) cleanup();

  expect(remove).toHaveBeenCalledWith('currententrychange', expect.any(Function));
  expect(undoButton(root).hidden).toBe(true);
});

it('a stale toast Undo cannot undo a newer fill', async () => {
  const root = start();
  await state.listener?.({ type: 'fill' });
  const stale = Array.from(root.querySelectorAll<HTMLButtonElement>('button.act'))
    .find((button) => button.textContent === 'Undo fill');
  if (!stale) throw new Error('the first fill offered no Undo toast action');

  await state.listener?.({ type: 'fill' });
  stale.click();

  expect(state.restoreFormState).not.toHaveBeenCalled();
  expect(root.textContent).toContain('That fill can no longer be undone.');
  expect(undoButton(root).hidden).toBe(false);

  undoButton(root).click();
  expect(state.restoreFormState).toHaveBeenCalledOnce();
});

it('starts the URL poll only when an undo exists and stops it when cleared', async () => {
  Object.defineProperty(window, 'navigation', { configurable: true, value: undefined });
  const set = vi.spyOn(globalThis, 'setInterval');
  const clear = vi.spyOn(globalThis, 'clearInterval');
  const polled = () => set.mock.calls.some(([, ms]) => ms === 500);

  start();
  expect(polled()).toBe(false);

  await fillOnce();
  expect(polled()).toBe(true);

  await state.listener?.({ type: 'mark-applied' });
  expect(clear).toHaveBeenCalled();
});

it('falls back to watching the URL when the Navigation API is missing', async () => {
  Object.defineProperty(window, 'navigation', { configurable: true, value: undefined });
  const root = start();
  await fillOnce();
  expect(undoButton(root).hidden).toBe(false);

  history.pushState({}, '', '/next');
  await new Promise((resolve) => setTimeout(resolve, 650));

  expect(undoButton(root).hidden).toBe(true);
});
