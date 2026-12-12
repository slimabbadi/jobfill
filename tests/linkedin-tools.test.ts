import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLinkedInHighlights } from '../src/content/linkedin-highlights';
import { createLinkedInMatcher, LINKEDIN_HOST } from '../src/lib/linkedin-match';
import { getToolEnabled, setToolEnabled, TOOLS, watchToolEnabled } from '../src/lib/tools';
import { mountLinkedInHighlighter } from '../src/entrypoints/linkedin.content';
import type { Application } from '../src/lib/types';

const storage = vi.hoisted(() => {
  const values = new Map<string, unknown>();
  const listeners = new Set<(changes: Record<string, { newValue?: unknown }>, area: string) => void>();
  const get = vi.fn(async (key: string) => ({ [key]: values.get(key) }));
  async function set(items: Record<string, unknown>) {
    for (const [key, value] of Object.entries(items)) {
      values.set(key, value);
      for (const listener of listeners) listener({ [key]: { newValue: value } }, 'local');
    }
  }
  return { values, listeners, get, set };
});

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: { get: storage.get, set: storage.set },
      onChanged: {
        addListener: (listener: Parameters<typeof storage.listeners.add>[0]) => storage.listeners.add(listener),
        removeListener: (listener: Parameters<typeof storage.listeners.delete>[0]) => storage.listeners.delete(listener),
      },
    },
  },
}));
vi.mock('wxt/utils/define-content-script', () => ({ defineContentScript: (config: unknown) => config }));

const tool = TOOLS.linkedinHighlighter;
const toolKey = 'tool:linkedin-highlighter';
const origin = `https://www.${LINKEDIN_HOST}`;
const fixture = readFileSync(join(__dirname, 'fixtures', 'linkedin-jobs.html'), 'utf8');
const badge = '[data-jobfill-linkedin-badge]';
const marker = '[data-jobfill-linkedin-status]';
const cleanups: (() => void)[] = [];

beforeEach(() => {
  storage.values.clear();
  storage.listeners.clear();
  storage.get.mockClear();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('tool preferences', () => {
  it('defaults every tool to off, persists explicit values, and falls back on invalid values', async () => {
    for (const entry of Object.values(TOOLS)) expect(await getToolEnabled(entry)).toBe(false);
    await setToolEnabled(tool, true);
    expect(storage.values.get(toolKey)).toBe(true);
    expect(await getToolEnabled(tool)).toBe(true);
    await setToolEnabled(tool, false);
    expect(await getToolEnabled(tool)).toBe(false);
    await storage.set({ [toolKey]: 'true' });
    expect(await getToolEnabled(tool)).toBe(false);
  });

  it('publishes live changes and ignores a stale initial read and changes after unsubscribe', async () => {
    const changed = vi.fn();
    let finishRead: (value: Record<string, unknown>) => void = () => {};
    storage.get.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const stop = watchToolEnabled(tool, changed);
    cleanups.push(stop);
    await setToolEnabled(tool, true);
    finishRead({ [toolKey]: false });
    await Promise.resolve();
    expect(changed.mock.calls).toEqual([[true]]);

    await storage.set({ [toolKey]: undefined });
    expect(changed.mock.calls).toEqual([[true], [false]]);
    stop();
    await setToolEnabled(tool, true);
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

function application(id: string, fields: Partial<Application>): Application {
  const at = new Date(2026, 10, 12).getTime();
  return {
    id, company: '', title: '', location: '', url: `${origin}/jobs/view/${id}`, urlKey: '',
    status: 'applied', source: '', notes: '', history: [{ status: 'applied', at }], createdAt: at, updatedAt: at,
    ...fields,
  };
}

function mountLinkedIn() {
  vi.stubGlobal('location', new URL(`${origin}/jobs/search/?currentJobId=101`));
  document.body.innerHTML = new DOMParser().parseFromString(fixture, 'text/html').body.innerHTML;
  cleanups.push(mountLinkedInHighlighter());
}

it('decorates current and recycled cards and the header, then removes all marks when switched off', async () => {
  const watch = vi.spyOn(MutationObserver.prototype, 'observe');
  const jobs = [
    application('101', { status: 'offer' }),
    application('202', { status: 'rejected', history: [] }),
    application('303', { company: 'Example Studio', title: 'Product Designer', url: 'https://example.com/designer' }),
    application('404', { status: 'filled' }),
  ];
  await storage.set({ applications: jobs });
  mountLinkedIn();
  await vi.waitFor(() => expect(storage.get).toHaveBeenCalledWith(toolKey));
  expect(watch).not.toHaveBeenCalled();
  expect(document.querySelector(badge)).toBeNull();

  await setToolEnabled(tool, true);
  await vi.waitFor(() => {
    const labels = Array.from(document.querySelectorAll(badge), (node) => node.textContent);
    expect(labels).toEqual(['Applied · 12 Nov', 'Rejected', 'Possibly applied', 'Applied · 12 Nov']);
  });
  expect(document.querySelectorAll(marker)).toHaveLength(4);
  expect(document.querySelector('[data-job-id="404"]')?.hasAttribute('data-jobfill-linkedin-status')).toBe(false);

  const recycled = document.querySelector('[data-occludable-job-id="101"]');
  expect(recycled).not.toBeNull();
  recycled?.setAttribute('data-occludable-job-id', '505');
  await vi.waitFor(() => expect(recycled?.querySelector(badge)).toBeNull());

  await storage.set({ applications: [application('101', { status: 'rejected', history: [] })] });
  await vi.waitFor(() => expect(document.querySelector('article')?.querySelector(badge)?.textContent).toBe('Rejected'));
  expect(document.querySelectorAll(marker)).toHaveLength(1);

  await setToolEnabled(tool, false);
  expect(document.querySelector(badge)).toBeNull();
  expect(document.querySelector(marker)).toBeNull();
  expect(storage.listeners.size).toBe(1);
  await storage.set({ applications: jobs });
  expect(document.querySelector(badge)).toBeNull();
});

it('marks an imported job by its screen-reader-hidden company line', () => {
  document.body.innerHTML = `
    <div role="button" tabindex="0" componentkey="job-card-component-ref-303">
      <div>
        <p><span>Selected, </span><span aria-hidden="true">Product Designer</span></p>
        <p><span class="visually-hidden">Company, </span><span aria-hidden="true">Example Studio</span></p>
      </div>
    </div>
  `;
  const imported = application('303', { company: 'Example Studio', title: 'Product Designer', url: '', urlKey: '' });
  createLinkedInHighlights(document).render(new URL(`${origin}/jobs/search-results/`), createLinkedInMatcher([imported]));
  expect(document.querySelector(badge)?.textContent).toBe('Possibly applied');
  expect(document.querySelector('[role="button"]')?.getAttribute('data-jobfill-linkedin-status')).toBe('possible-applied');
});

it('reads a card that only has paragraphs for its title and company', () => {
  // Shape a layout change can leave behind: no class names, no posting ID, just the text.
  document.body.innerHTML = `
    <div data-view-name="job-card">
      <div><p>Product Designer</p><p>Example Studio</p><p>Berlin</p></div>
    </div>
  `;
  const imported = application('303', { company: 'Example Studio', title: 'Product Designer', url: '', urlKey: '' });
  createLinkedInHighlights(document).render(new URL(`${origin}/jobs/search-results/`), createLinkedInMatcher([imported]));
  expect(document.querySelector(`[data-view-name="job-card"] ${badge}`)?.textContent).toBe('Possibly applied');
});

it('follows a card whose text changes without its element or URL changing', async () => {
  await storage.set({
    applications: [
      application('101', { company: 'Example Systems', title: 'Platform Engineer', url: '', urlKey: '' }),
      application('202', { company: 'Example Labs', title: 'Research Engineer', status: 'rejected', history: [] }),
    ],
  });
  // A virtualized card that carries no posting link: only its text says which job it shows.
  vi.stubGlobal('location', new URL(`${origin}/jobs/search/?currentJobId=101`));
  document.body.innerHTML = `
    <ul>
      <li>
        <div class="job-card-container">
          <div class="artdeco-entity-lockup__content">
            <h2><a class="job-card-list__title">Platform Engineer</a></h2>
            <p class="artdeco-entity-lockup__subtitle">Example Systems</p>
          </div>
        </div>
      </li>
    </ul>
  `;
  cleanups.push(mountLinkedInHighlighter());
  await setToolEnabled(tool, true);
  const card = document.querySelector('.job-card-container') as HTMLElement;
  await vi.waitFor(() => expect(card.querySelector(badge)?.textContent).toBe('Possibly applied'));

  // The same card, recycled in place to another company and role: the badge must follow the text.
  const title = card.querySelector('.job-card-list__title')!;
  const company = card.querySelector('.artdeco-entity-lockup__subtitle')!;
  title.textContent = 'Research Engineer';
  company.textContent = 'Example Labs';
  await vi.waitFor(() => expect(card.querySelector(badge)?.textContent).toBe('Possibly rejected'));

  // A role nothing in Jobfill matches loses the badge instead of keeping the old one.
  title.textContent = 'Site Reliability Engineer';
  company.textContent = 'Example Services';
  await vi.waitFor(() => expect(card.querySelector(badge)).toBeNull());

  // A card the list renders after the first scan still gets its badge.
  const fresh = document.createElement('li');
  fresh.innerHTML = `
    <div class="job-card-container">
      <div class="artdeco-entity-lockup__content">
        <h2><a class="job-card-list__title">Platform Engineer</a></h2>
        <p class="artdeco-entity-lockup__subtitle">Example Systems</p>
      </div>
    </div>
  `;
  document.querySelector('ul')!.append(fresh);
  await vi.waitFor(() => expect(fresh.querySelector(badge)?.textContent).toBe('Possibly applied'));
});

it('uses the active URL for detail headers without a posting link', () => {
  document.body.innerHTML = `
    <article data-job-id="202">
      <a class="job-card-list__title" href="/jobs/view/202">Research Engineer</a>
      <p class="job-card-container__company-name">Example Labs</p>
    </article>
    <section class="job-details-jobs-unified-top-card__container--two-pane">
      <a href="/company/example-labs"><img alt="Example Labs"></a>
      <h1>Research Engineer</h1>
      <p class="job-details-jobs-unified-top-card__company-name">Example Labs</p>
    </section>
  `;
  const highlights = createLinkedInHighlights(document);
  const match = createLinkedInMatcher([application('202', { status: 'rejected', history: [] })]);

  highlights.render(new URL(`${origin}/jobs/search/?currentJobId=202`), match);
  expect(document.querySelector(`section ${badge}`)?.textContent).toBe('Rejected');

  document.querySelector('article')?.remove();
  highlights.clear();
  highlights.render(new URL(`${origin}/jobs/view/202/`), match);
  expect(document.querySelector(`section ${badge}`)?.textContent).toBe('Rejected');
});

it('tags other roles at a company you applied to or were rejected by', () => {
  document.body.innerHTML = `
    <article data-job-id="303">
      <a class="job-card-list__title" href="/jobs/view/303">Data Engineer</a>
      <p class="job-card-container__company-name">Example Labs</p>
    </article>
    <article data-job-id="404">
      <a class="job-card-list__title" href="/jobs/view/404">Designer</a>
      <p class="job-card-container__company-name">Other Co</p>
    </article>
  `;
  const match = createLinkedInMatcher([
    application('202', { company: 'Example Labs', title: 'Research Engineer', status: 'rejected', history: [] }),
  ]);
  createLinkedInHighlights(document).render(new URL(`${origin}/jobs/search/`), match);

  const card = document.querySelector('[data-job-id="303"]');
  expect(card?.getAttribute('data-jobfill-linkedin-status')).toBe('company-rejected');
  expect(card?.querySelector(badge)?.textContent).toBe('Rejected here before');
  expect(document.querySelector(`[data-job-id="404"] ${badge}`)).toBeNull();
});

it('marks cards and the header in the 2026 search-results layout', () => {
  // Shape of linkedin.com/jobs/search-results/ in December 2026: hashed classes, IDs only in componentkey.
  document.body.innerHTML = `
    <div componentkey="job-card-component-ref-101">
      <div role="button" tabindex="0" componentkey="job-card-component-ref-101">
        <img alt="">
        <div class="text">
          <p><span>Selected, Platform Engineer (m/w/d)</span><span aria-hidden="true">Platform Engineer (m/w/d)</span></p>
          <p>Example Systems</p>
          <p>Frankfurt am Main (Hybrid)</p>
        </div>
      </div>
    </div>
    <div componentkey="job-card-component-ref-303">
      <div role="button" tabindex="0" componentkey="job-card-component-ref-303">
        <div>
          <p><span>Designer (Verified job)</span><span aria-hidden="true">Designer</span></p>
          <p>Example Labs</p>
        </div>
      </div>
    </div>
    <div class="detail">
      <a href="${origin}/company/example-systems/life/" aria-label="Company, Example Systems.">Example Systems</a>
      <div><p><a href="${origin}/jobs/view/101/?trackingId=abc">Platform Engineer (m/w/d)</a></p></div>
      <p>Frankfurt am Main, Hesse, Germany</p>
    </div>
  `;
  const match = createLinkedInMatcher([
    application('101', { company: 'Example Systems', title: 'Platform Engineer (m/w/d)' }),
    application('202', { company: 'Example Labs', title: 'Research Engineer', status: 'rejected', history: [] }),
  ]);
  createLinkedInHighlights(document).render(new URL(`${origin}/jobs/search-results/?currentJobId=101`), match);

  expect(document.querySelector(`[role="button"][componentkey$="-101"] > .text > ${badge}`)?.textContent).toBe('Applied · 12 Nov');
  expect(document.querySelector(`[role="button"][componentkey$="-303"] ${badge}`)?.textContent).toBe('Rejected here before');
  expect(document.querySelector('.detail')?.getAttribute('data-jobfill-linkedin-status')).toBe('applied');
  expect(document.querySelector('.detail')?.hasAttribute('data-jobfill-linkedin-pad')).toBe(true);
  expect(document.querySelectorAll(badge)).toHaveLength(3);
});

it('links the badge to the job in Jobfill without selecting LinkedIn’s card', () => {
  document.body.innerHTML = `
    <div role="button" tabindex="0" componentkey="job-card-component-ref-101">
      <div><p><span aria-hidden="true">Platform Engineer</span></p><p>Example Systems</p></div>
    </div>
  `;
  const card = document.querySelector('[role="button"]');
  const selected = vi.fn();
  card?.addEventListener('click', selected);
  const match = createLinkedInMatcher([application('101', { company: 'Example Systems', title: 'Platform Engineer' })]);
  const highlights = createLinkedInHighlights(document);

  highlights.render(new URL(`${origin}/jobs/search-results/`), match, (job) => `https://jobs.example.com/jobs/${job.id}`);
  const link = card?.querySelector<HTMLAnchorElement>(`${badge} a`);
  expect(card?.querySelector(badge)?.textContent).toBe('Applied · 12 Nov · Open in Jobfill');
  expect(link?.href).toBe('https://jobs.example.com/jobs/101');
  expect(link?.target).toBe('_blank');
  link?.addEventListener('click', (event) => event.preventDefault());
  link?.click();
  expect(selected).not.toHaveBeenCalled();

  highlights.render(new URL(`${origin}/jobs/search-results/`), match, () => undefined);
  expect(card?.querySelector(`${badge} a`)).toBeNull();
});
