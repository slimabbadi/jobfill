import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The analytics page. Jobs are seeded through the sync API, the way a device adds them, in a week
// far enough back that other tests' jobs cannot fall inside the range.

const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

async function push(mutation: unknown) {
  const response = await fetch(`${server()}/api/sync`, { method: 'POST', headers: headers(), body: JSON.stringify(mutation) });
  expect(response.ok).toBe(true);
}

interface Seed {
  id: string;
  status: 'saved' | 'applied' | 'interviewing' | 'offer' | 'rejected';
  appliedAt?: number;
  history: { status: Seed['status']; at: number }[];
}

const at = (day: string) => Date.parse(`${day}T09:00:00Z`);
const run = Date.now().toString(36);
const id = (name: string) => `analytics-${run}-${name}`;

const jobs: Seed[] = [
  {
    // Turned down after interviewing: still counts as an interview, and as heard back.
    id: id('rejected'), status: 'rejected', appliedAt: at('2019-01-08'),
    history: [
      { status: 'applied', at: at('2019-01-08') },
      { status: 'interviewing', at: at('2019-01-10') },
      { status: 'rejected', at: at('2019-02-01') },
    ],
  },
  {
    id: id('offer'), status: 'offer', appliedAt: at('2019-01-15'),
    history: [{ status: 'applied', at: at('2019-01-15') }, { status: 'offer', at: at('2019-01-20') }],
  },
  {
    id: id('silent'), status: 'applied', appliedAt: at('2019-01-29'),
    history: [{ status: 'applied', at: at('2019-01-29') }],
  },
];

/** A deleted application and an unsent saved job: neither may appear in analytics. */
const deletedJob: Seed = {
  id: id('deleted'), status: 'applied', appliedAt: at('2019-01-08'),
  history: [{ status: 'applied', at: at('2019-01-08') }],
};
const unsentJob: Seed = {
  id: id('unsent'), status: 'saved',
  history: [{ status: 'saved', at: at('2019-01-09') }],
};
const hidden: Seed[] = [deletedJob, unsentJob];

function application(job: Seed) {
  const created = job.appliedAt ?? at('2019-01-09');
  return {
    kind: 'upsert',
    job: {
      id: job.id, company: job.id, title: 'Engineer', location: '', source: 'e2e', status: job.status,
      appliedAt: job.appliedAt, createdAt: created, updatedAt: created + 3_600_000, notes: '',
      url: `https://jobs.example.com/${job.id}`, urlKey: `jobs.example.com/${job.id}`, history: job.history,
    },
  };
}

test.beforeAll(async () => {
  for (const job of jobs) await push(application(job));
  await push(application(deletedJob));
  await push({ kind: 'delete', id: deletedJob.id, updatedAt: at('2019-02-02') });
  await push(application(unsentJob));
});

test.afterAll(async () => {
  const updatedAt = Date.now() + 120_000;
  for (const id of [...jobs, ...hidden].map((job) => job.id)) {
    await push({ kind: 'delete', id, updatedAt });
  }
});

const chart = (page: Page) => page.getByRole('table', { name: /Applications sent each week/ });
const outcomes = (page: Page) => page.getByRole('region', { name: 'What came back' });
const step = (page: Page, key: string) => outcomes(page).locator(`[data-step="${key}"]`);
const sources = (page: Page) => page.getByRole('region', { name: 'Where they came from' });
const stages = (page: Page) => page.getByRole('region', { name: 'Average time in stage' });

test('weekly volume and conversions come from sent applications in the chosen range', async ({ page }) => {
  await page.goto(`${server()}/analytics?from=2019-01-07&to=2019-02-03`);

  await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'From', exact: true })).toHaveValue('2019-01-07');
  await expect(page.getByRole('textbox', { name: 'To', exact: true })).toHaveValue('2019-02-03');
  await expect(page.getByText(/7 Jan – 3 Feb 2019 · 4 weeks/)).toBeVisible();

  await expect(chart(page).getByRole('row')).toHaveCount(5);
  await expect(chart(page).locator('[data-week="2019-01-07"]')).toContainText('1');
  await expect(chart(page).locator('[data-week="2019-01-14"]')).toContainText('1');
  await expect(chart(page).locator('[data-week="2019-01-21"]')).toContainText('0');
  await expect(chart(page).locator('[data-week="2019-01-28"]')).toContainText('1');

  // Deleted and unsent jobs are left out; each job counts once however many stages it passed.
  await expect(step(page, 'sent')).toContainText('3');
  await expect(step(page, 'sent')).toContainText('100%');
  await expect(step(page, 'heard')).toContainText('2');
  await expect(step(page, 'heard')).toContainText('67%');
  await expect(step(page, 'interviewing')).toContainText('2');
  await expect(step(page, 'offers')).toContainText('1');
  await expect(step(page, 'offers')).toContainText('33%');
  // The proxy is spelled out: status changes, not every reply; no interview inferred from a rejection.
  await expect(page.getByText(/status changes you confirmed/)).toBeVisible();
  await expect(page.getByText(/not from every email reply/)).toBeVisible();
  await expect(page.getByText(/A rejection alone doesn’t count as an interview/)).toBeVisible();
  await expect(step(page, 'interviewing')).toContainText('Interviewed');

  // Source performance: all three sent from e2e, two reached interviewing or later.
  const sourceRow = sources(page).getByRole('row', { name: /e2e/ });
  await expect(sourceRow).toContainText('3');
  await expect(sourceRow).toContainText('2 · 67%');

  // Time in stage comes from the confirmed timeline: the offered and rejected jobs both move on.
  await expect(stages(page)).toContainText('Applied');
  await expect(stages(page)).toContainText('days');
});

test('a week opens exactly the jobs counted in it', async ({ page }) => {
  await page.goto(`${server()}/analytics?from=2019-01-07&to=2019-02-03`);

  await page.getByRole('link', { name: '14 Jan: 1 application' }).click();
  await expect(page).toHaveURL(/week=2019-01-14/);

  const week = page.getByRole('region', { name: 'Week of 14 Jan' });
  await expect(week.locator('ul a')).toHaveCount(1);
  await expect(week.locator('ul a')).toContainText(id('offer'));
  // The empty week opens too, and says so rather than showing another week's jobs.
  await page.getByRole('link', { name: '21 Jan: 0 applications' }).click();
  await expect(page.getByRole('region', { name: 'Week of 21 Jan' })).toContainText('No applications were sent in that week');
});

test('the date controls redraw the range', async ({ page }) => {
  await page.goto(`${server()}/analytics?from=2019-01-07&to=2019-02-03`);

  await page.getByRole('textbox', { name: 'From', exact: true }).fill('2019-01-14');
  await page.getByRole('textbox', { name: 'To', exact: true }).fill('2019-01-20');
  await page.getByRole('button', { name: 'Show' }).click();

  await expect(page).toHaveURL(/from=2019-01-14&to=2019-01-20/);
  await expect(page.getByText(/14 Jan – 20 Jan 2019 · 1 week/)).toBeVisible();
  await expect(chart(page).getByRole('row')).toHaveCount(2);
  await expect(chart(page).locator('[data-week="2019-01-14"]')).toContainText('1');
  await expect(step(page, 'sent')).toContainText('1');
  await expect(step(page, 'offers')).toContainText('1');

  // A range with nothing sent says so instead of drawing an empty chart.
  await page.getByRole('textbox', { name: 'From', exact: true }).fill('2019-01-01');
  await page.getByRole('textbox', { name: 'To', exact: true }).fill('2019-01-06');
  await page.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('heading', { name: 'No applications sent in this range' })).toBeVisible();
  await expect(chart(page)).toHaveCount(0);
});

test('the Analytics tab fits the phone navigation', async ({ page }) => {
  await page.goto(`${server()}/analytics`);

  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Analytics' })).toHaveAttribute('aria-current', 'page');

  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 });
    await expect(nav.getByRole('link')).toHaveCount(5);

    const boxes = await nav.getByRole('link').evaluateAll((nodes) => nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return { text: node.textContent, left: box.left, right: box.right, height: box.height };
    }));
    for (const box of boxes) {
      expect(box.left, box.text ?? '').toBeGreaterThanOrEqual(0);
      expect(box.right, box.text ?? '').toBeLessThanOrEqual(width);
      expect(box.height, box.text ?? '').toBeGreaterThanOrEqual(44);
    }

    // Nothing on the page may push the layout sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  }
});
