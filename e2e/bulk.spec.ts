import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { pullAllChanges } from './fixtures';
import type { Page } from '@playwright/test';
import { seedJob, seedMutation } from './seed';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;

const server = () => process.env.E2E_SERVER!;
const headers = () => ({ authorization: `Bearer ${process.env.E2E_TOKEN!}`, 'content-type': 'application/json' });

async function push(mutation: unknown) {
  const response = await fetch(`${server()}/api/sync`, { method: 'POST', headers: headers(), body: JSON.stringify(mutation) });
  expect(response.ok).toBe(true);
}

/** Puts jobs on the server, as a device would, applied unless told otherwise. `daysAgo` backdates the application. Returns their ids. */
async function seedJobs(prefix: string, companies: string[], status = 'applied', daysAgo: number[] = []) {
  const now = Date.now();
  const ids = companies.map((_, i) => `${prefix}-${i}`);
  for (const [i, company] of companies.entries()) {
    const job = {
      id: ids[i], company, title: 'Engineer', location: '', url: '', urlKey: '', source: '', status, notes: '',
      appliedAt: now - (daysAgo[i] ?? 0) * 86_400_000, createdAt: now, updatedAt: now, history: [{ status, at: now }],
    };
    await push({ kind: 'upsert', job });
  }
  return ids;
}

/** The statuses the server holds, so a test checks what was saved, not just what is drawn. */
async function statuses(ids: string[]) {
  const changes = await pullAllChanges(server(), process.env.E2E_TOKEN!);
  return Object.fromEntries(ids.map((id) => [id, changes.find((c) => c.job?.id === id)?.job?.status]));
}

const forget = async (ids: string[]) => {
  for (const id of ids) await push({ kind: 'delete', id, updatedAt: Date.now() + 60_000 });
};

const stageCount = (page: Page, name: string) => page.locator('.board > section', { has: page.getByRole('heading', { name }) }).locator('.column-head .count');

test('Today offers next steps after the last open job closes', async ({ page }) => {
  const seed = seedMutation();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${server()}/jobs/${seedJob.id}`);
    const connect = page.getByRole('link', { name: 'Connect Gmail' });
    await expect(connect).toHaveAttribute('href', '/api/gmail/connect');
    await page.getByRole('button', { name: 'Rejected' }).click();
    await expect.poll(() => statuses([seedJob.id])).toEqual({ [seedJob.id]: 'rejected' });

    await page.goto(server());
    await expect(connect).toHaveAttribute('href', '/api/gmail/connect');
    const main = page.getByRole('main');
    await expect(main.getByRole('link', { name: 'Add job' })).toHaveAttribute('href', '/jobs/new');
    await main.getByRole('link', { name: 'Open the board' }).click();
    await expect(page).toHaveURL(`${server()}/board`);
  } finally {
    await push({ ...seed, job: { ...seed.job, updatedAt: Date.now() } });
  }
});

test('long job lists show a preview and bulk selection follows the shown cards', async ({ page }) => {
  const ids = await seedJobs('preview-board', Array.from({ length: 10 }, (_, i) => `Previewco ${i + 1}`));
  try {
    await page.goto(`${server()}/board?q=Previewco&sort=company`);
    const applied = page.getByRole('region', { name: 'Applied' });
    const expand = applied.getByRole('button', { name: 'Show 2 more' });
    await expect(stageCount(page, 'Applied')).toHaveText('10');
    await expect(applied.getByRole('link', { name: /Previewco/ })).toHaveCount(8);
    await expect(expand).toHaveAttribute('aria-expanded', 'false');

    // Selecting the whole column shows the whole column, so nothing picked is hidden.
    const selectAll = applied.getByLabel('Select all in Applied');
    await selectAll.check();
    await expect(page.getByText('10 selected')).toBeVisible();
    await expect(applied.getByRole('link', { name: /Previewco/ })).toHaveCount(10);
    await expect(expand).toHaveCount(0);

    // Folding the preview back lets go of the cards it hides, and the column reads as partly picked.
    await applied.getByRole('button', { name: 'Show fewer' }).click();
    await expect(page.getByText('8 selected')).toBeVisible();
    await expect(applied.getByRole('link', { name: /Previewco 10/ })).toHaveCount(0);
    await expect(selectAll).not.toBeChecked();
    await selectAll.click();
    await expect(page.getByText('10 selected')).toBeVisible();
    await applied.getByRole('button', { name: 'Show fewer' }).click();
    await page.getByLabel('Search jobs').fill('Previewco 10');
    await expect(applied.getByRole('link', { name: /Previewco 10/ })).toBeVisible();
    await expect(expand).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${server()}/?jobs-q=Previewco`);
    const waiting = page.getByRole('region', { name: /Waiting to hear/ });
    await expect(waiting.getByRole('link', { name: /Previewco/ })).toHaveCount(8);
    await waiting.getByRole('button', { name: 'Show 2 more' }).click();
    await expect(waiting.getByRole('link', { name: /Previewco/ })).toHaveCount(10);
  } finally {
    await forget(ids);
  }
});

/** What each line of Today's waiting list draws: the days it says, and how much of its track the bar fills. */
async function waitLines(page: Page) {
  return page.locator('#today-waiting-jobs > li').evaluateAll((items) => items.map((item) => {
    const track = item.querySelector('.track')!.getBoundingClientRect();
    const bar = item.querySelector('.track > span')!.getBoundingClientRect();
    const label = item.querySelector('.days')!.textContent!;
    return {
      name: item.querySelector('strong')!.textContent!,
      days: label === 'Today' ? 0 : Number.parseInt(label, 10),
      fill: bar.width / track.width,
    };
  }));
}

test('the waiting tracks scale to the longest wait on screen, and the tick only shows where it means something', async ({ page }) => {
  const ages = [0, 1, 2, 3, 4, 5, 6, 7, 40, 90];
  const ids = await seedJobs('wait-track', ages.map((age) => `Waitco ${age}d`), 'applied', ages);
  const waiting = page.getByRole('region', { name: /Waiting to hear/ });
  const tick = page.locator('#today-waiting-jobs[data-tick]');
  const near = (actual: number, expected: number) => expect(actual).toBeCloseTo(expected, 1);
  try {
    // Newest first, the eight-line preview hides the 40 and 90 day waits, so the 7-day wait fills its track.
    await page.goto(`${server()}/?jobs-q=Waitco&jobs-sort=applied`);
    await expect(waiting.getByRole('link', { name: /Waitco/ })).toHaveCount(8);
    let lines = await waitLines(page);
    expect(Math.max(...lines.map((l) => l.days))).toBe(7);
    for (const line of lines) near(line.fill, line.days / 7);
    // Nobody has waited past the follow-up threshold on screen, so there is nothing to mark.
    await expect(tick).toHaveCount(0);
    expect(lines.find((l) => l.days === 0)!.fill).toBe(0);

    // Showing the rest rescales every line to the 90-day wait, and day 14 now falls inside the track.
    await waiting.getByRole('button', { name: 'Show 2 more' }).click();
    await expect(waiting.getByRole('link', { name: /Waitco/ })).toHaveCount(10);
    await expect.poll(async () => (await waitLines(page)).find((l) => l.days === 7)!.fill).toBeCloseTo(7 / 90, 1);
    lines = await waitLines(page);
    for (const line of lines) near(line.fill, line.days / 90);
    near(lines.find((l) => l.days === 90)!.fill, 1);
    await expect(tick).toHaveCount(1);
    const due = await tick.evaluate((list) => {
      const track = list.querySelector('.track')!.getBoundingClientRect();
      return (Number.parseFloat(getComputedStyle(list).getPropertyValue('--due')) / 100) * track.width;
    });
    expect(due).toBeGreaterThan(0);
    await expect(waiting.getByText('marked by the tick')).toBeVisible();

    // A search that leaves only short waits rescales again, and the tick goes with the long ones.
    await page.getByLabel('Search today’s jobs').fill('Waitco 2d');
    await expect(waiting.getByRole('link', { name: /Waitco 2d/ })).toHaveCount(1);
    await expect(waiting.getByRole('link', { name: /Waitco/ })).toHaveCount(1);
    await expect.poll(async () => (await waitLines(page))[0]!.fill).toBeCloseTo(1, 1);
    lines = await waitLines(page);
    expect(lines).toHaveLength(1);
    near(lines[0]!.fill, 1);
    await expect(tick).toHaveCount(0);

    // A wait of zero days has nothing to draw, and a list of only those has nothing to divide by.
    await page.getByLabel('Search today’s jobs').fill('Waitco 0d');
    await expect(waiting.getByRole('link', { name: /Waitco 0d/ })).toHaveCount(1);
    await expect(waiting.getByRole('link', { name: /Waitco/ })).toHaveCount(1);
    lines = await waitLines(page);
    expect(lines).toEqual([{ name: 'Waitco 0d', days: 0, fill: 0 }]);
    await expect(tick).toHaveCount(0);
  } finally {
    await forget(ids);
  }
});

test('waiting preview rescales smoothly when 47 older jobs are shown and hidden', async ({ page }, testInfo) => {
  const ages = [...Array(4).fill(2), ...Array(4).fill(3), ...Array(47).fill(30)];
  const ids = await seedJobs('wait-preview', ages.map((_, i) => `Preview wait ${String(i).padStart(2, '0')}`), 'applied', ages);
  const waiting = page.getByRole('region', { name: /Waiting to hear/ });
  const firstBar = waiting.locator('.track > span').first();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${server()}/?jobs-q=Preview%20wait&jobs-sort=applied`);
    await expect(waiting.getByRole('button', { name: 'Show 47 more' })).toBeVisible();
    let lines = await waitLines(page);
    expect(lines.map((line) => line.days)).toEqual(ages.slice(0, 8));
    for (const line of lines) expect(line.fill).toBeCloseTo(line.days / 3, 2);
    await waiting.screenshot({ path: testInfo.outputPath('waiting-preview.png') });

    await waiting.getByRole('button', { name: 'Show 47 more' }).click();
    await expect(waiting.locator('li')).toHaveCount(55);
    const expandedAnimation = await firstBar.evaluate((bar) => {
      const animation = bar.getAnimations()[0];
      if (!animation) return null;
      animation.pause();
      animation.currentTime = 120;
      return bar.getBoundingClientRect().width / bar.parentElement!.getBoundingClientRect().width;
    });
    expect(expandedAnimation).not.toBeNull();
    expect(expandedAnimation!).toBeGreaterThan(2 / 30);
    expect(expandedAnimation!).toBeLessThan(2 / 3);
    await firstBar.evaluate((bar) => bar.getAnimations().forEach((animation) => animation.finish()));
    await expect.poll(async () => (await waitLines(page))[0]!.fill).toBeCloseTo(2 / 30, 2);
    await expect.poll(async () => (await waitLines(page)).every((line) => Math.abs(line.fill - line.days / 30) < 0.01)).toBe(true);
    lines = await waitLines(page);
    expect(lines.at(-1)!.fill).toBeCloseTo(1, 2);
    await waiting.screenshot({ path: testInfo.outputPath('waiting-expanded.png') });

    await waiting.getByRole('button', { name: 'Show fewer' }).click();
    await expect(waiting.locator('li')).toHaveCount(8);
    const collapsedAnimation = await firstBar.evaluate((bar) => {
      const animation = bar.getAnimations()[0];
      if (!animation) return null;
      animation.pause();
      animation.currentTime = 120;
      return bar.getBoundingClientRect().width / bar.parentElement!.getBoundingClientRect().width;
    });
    expect(collapsedAnimation).not.toBeNull();
    expect(collapsedAnimation!).toBeGreaterThan(2 / 30);
    expect(collapsedAnimation!).toBeLessThan(2 / 3);
    await firstBar.evaluate((bar) => bar.getAnimations().forEach((animation) => animation.finish()));
    await expect.poll(async () => (await waitLines(page))[0]!.fill).toBeCloseTo(2 / 3, 2);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await waiting.getByRole('button', { name: 'Show 47 more' }).click();
    await expect(waiting.locator('li')).toHaveCount(55);
    expect(await firstBar.evaluate((bar) => bar.getAnimations().length)).toBe(0);
    expect((await waitLines(page))[0]!.fill).toBeCloseTo(2 / 30, 2);
  } finally {
    await forget(ids);
  }
});

test('a quiet application says so on the board and on its job page, and a short history has no controls', async ({ page }) => {
  const ids = await seedJobs('quiet-job', ['Quietco Old', 'Quietco New'], 'applied', [20, 3]);
  try {
    await page.goto(`${server()}/board?q=Quietco`);
    const old = page.locator('.card', { hasText: 'Quietco Old' });
    const fresh = page.locator('.card', { hasText: 'Quietco New' });
    await expect(old.locator('.when')).toHaveText(/^\d+ days waiting$/);
    await expect(fresh.locator('.when')).not.toHaveText(/waiting/);
    // Amber alone isn't a signal, so the words carry it too, and only for a card that is still applied.
    await expect(old.locator('.when')).toHaveAttribute('data-quiet', 'true');
    await expect(fresh.locator('.when[data-quiet]')).toHaveCount(0);
    await old.getByLabel('Status of Quietco Old').selectOption('interviewing');
    await expect(old.locator('.when[data-quiet]')).toHaveCount(0);

    // Once the job is past applied there is no wait to report; setting it back brings the line back.
    await expect.poll(() => statuses([ids[0]!])).toEqual({ [ids[0]!]: 'interviewing' });
    await page.goto(`${server()}/jobs/${ids[0]}`);
    await expect(page.getByRole('button', { name: 'Interviewing', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.job-wait')).toHaveCount(0);
    await page.getByRole('button', { name: 'Applied', exact: true }).click();
    await expect.poll(() => statuses([ids[0]!])).toEqual({ [ids[0]!]: 'applied' });
    await page.reload();
    await expect(page.locator('.job-wait')).toHaveText(/^Applied \d+ \w+ \d{4}, \d+ days ago\. Worth a follow-up\.$/);
    await page.goto(`${server()}/jobs/${ids[1]}`);
    await expect(page.locator('.job-wait')).toHaveText(/days ago\.$/);
    await expect(page.locator('.job-wait')).not.toContainText('follow-up');

    // One status event is nothing to search, filter or sort.
    await expect(page.getByRole('heading', { name: 'What’s happened' })).toBeVisible();
    await expect(page.getByLabel('Search job history')).toHaveCount(0);
  } finally {
    await forget(ids);
  }
});

test('Today’s stat strip links to its sections through valid list markup', async ({ page }) => {
  const ids = await seedJobs('stat-links', ['Statco One'], 'applied', [2]);
  try {
    await page.goto(server());
    const strip = page.locator('dl.stats');
    // Only div groups of dt and dd may sit directly in a dl, so the link lives inside the term.
    await expect(strip.locator(':scope > :not(div)')).toHaveCount(0);
    await expect(strip.locator('.stat dt a')).not.toHaveCount(0);
    const waiting = page.getByRole('link', { name: 'Waiting to hear', exact: true });
    await expect(waiting).toHaveAttribute('href', '#waiting');
    // The whole cell is the target, not just the words.
    const cell = await waiting.locator('xpath=ancestor::div[contains(@class,"stat")]').boundingBox();
    await page.mouse.click(cell!.x + cell!.width - 8, cell!.y + 8);
    await expect(page).toHaveURL(/#waiting$/);
  } finally {
    await forget(ids);
  }
});

test('picks jobs on the board, moves them together, and undoes the move', async ({ page }) => {
  const ids = await seedJobs('bulk-board', ['Bulkco Alpha', 'Bulkco Beta', 'Bulkco Gamma', 'Bulkco Delta']);
  try {
    await page.goto(`${server()}/board`);
    // The search narrows what "select all" means.
    await page.getByLabel('Search jobs').fill('Bulkco');
    await page.getByLabel('Select Bulkco Alpha').check();
    await page.getByLabel('Select Bulkco Gamma').click({ modifiers: ['Shift'] });
    await expect(page.getByText('3 selected')).toBeVisible();

    await page.getByLabel('Move selected jobs to').selectOption('interviewing');
    await expect(page.getByText('3 jobs moved to Interviewing.')).toBeVisible();
    await expect(page.getByText('selected')).toBeHidden();
    await expect.poll(() => statuses(ids)).toEqual({
      'bulk-board-0': 'interviewing', 'bulk-board-1': 'interviewing', 'bulk-board-2': 'interviewing', 'bulk-board-3': 'applied',
    });
    await expect(stageCount(page, 'Interviewing')).toHaveText('3');

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Moved 3 jobs back.')).toBeVisible();
    await expect.poll(() => statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));

    // Ctrl+A picks what the search shows, and Escape lets go.
    await page.getByLabel('Select Bulkco Delta').focus();
    await page.keyboard.press('Control+A');
    await expect(page.getByText('4 selected')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('4 selected')).toBeHidden();
  } finally {
    await forget(ids);
  }
});

test('marking a long column rejected moves every job in it, not just the preview', async ({ page }) => {
  const ids = await seedJobs('reject-column', Array.from({ length: 10 }, (_, i) => `Rejectco ${i + 1}`), 'interviewing');
  try {
    await page.goto(`${server()}/board?q=Rejectco`);
    const interviewing = page.getByRole('region', { name: 'Interviewing' });
    await expect(stageCount(page, 'Interviewing')).toHaveText('10');
    await interviewing.getByLabel('Select all in Interviewing').check();
    await expect(page.getByText('10 selected')).toBeVisible();

    await page.getByRole('button', { name: 'Mark rejected' }).click();
    await expect(page.getByText('10 jobs moved to Rejected.')).toBeVisible();
    await expect.poll(() => statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'rejected'])));
    await expect(stageCount(page, 'Interviewing')).toHaveText('0');
    await expect(stageCount(page, 'Rejected')).toHaveText('10');
  } finally {
    await forget(ids);
  }
});

test('accepts every reply that has a job, together, and undoes it', async ({ page }) => {
  const ids = await seedJobs('bulk-reply', ['Replyco One', 'Replyco Two', 'Replyco Three']);
  try {
    const mail = [
      { id: 'bulk-mail-0', jobId: ids[0], subject: 'Replyco interview', kind: 'interview' },
      { id: 'bulk-mail-1', jobId: ids[1], subject: 'Replyco offer', kind: 'offer' },
      { id: 'bulk-mail-2', jobId: ids[2], subject: 'Replyco rejection', kind: 'rejected' },
    ];
    await run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', JSON.stringify(mail)], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });

    await page.goto(server());
    await expect(page.getByRole('button', { name: /Replies to check/ })).toBeVisible();
    // Nothing changes until it is accepted.
    expect(await statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));

    await page.getByRole('button', { name: 'Select all' }).click();
    await page.getByRole('button', { name: 'Accept 3' }).click();
    await expect(page.getByText('3 replies accepted, 3 statuses changed.')).toBeVisible();
    await expect.poll(() => statuses(ids)).toEqual({ 'bulk-reply-0': 'interviewing', 'bulk-reply-1': 'offer', 'bulk-reply-2': 'rejected' });
    await expect(page.getByLabel(/Select reply:/)).toHaveCount(0);

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('3 replies back in Replies to check.')).toBeVisible();
    await expect.poll(() => statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));
    await expect(page.getByLabel(/Select reply:/)).toHaveCount(3);

    // Folding a section is remembered.
    await page.getByRole('button', { name: /Replies to check/ }).click();
    await page.reload();
    await expect(page.getByRole('button', { name: /Replies to check/ })).toHaveAttribute('aria-expanded', 'false');
  } finally {
    // The emails are not tied to the jobs' lifetime, so later tests would still see them as replies.
    await run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', '--delete', JSON.stringify([0, 1, 2].map((i) => `bulk-mail-${i}`))], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });
    await forget(ids);
  }
});

test('Today’s Gmail line tells never connected, stale and needs reconnecting apart, with a way back', async ({ page }) => {
  const ids = await seedJobs('gmail-health', ['Healthco']);
  const gmail = (args: string[]) =>
    run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-gmail.ts', ...args], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });
  const panel = () => page.getByRole('region', { name: 'Gmail connection' });
  try {
    // Google no longer accepts the token: the last successful read is still named, and the way out is here.
    await gmail([JSON.stringify({
      needsReauth: true, problem: 'Google no longer accepts this connection.',
      lastSuccessAt: Date.now() - 5 * 60_000, lastRunAt: Date.now(),
    })]);
    await page.goto(`${server()}/`);
    await expect(panel()).toContainText('Needs reconnecting');
    await expect(panel().getByRole('alert')).toContainText('Google no longer accepts this connection.');
    await expect(panel()).toContainText(/Last successful check/);
    await expect(panel()).toContainText('catches up on what arrived while it couldn’t check');
    await expect(panel().getByRole('link', { name: 'Reconnect Gmail' })).toHaveAttribute('href', '/api/gmail/connect');
    // Settings offers the same reconnect, and says what it will read again.
    await page.goto(`${server()}/settings`);
    await expect(page.getByRole('link', { name: 'Reconnect Gmail' })).toHaveAttribute('href', '/api/gmail/connect');
    await expect(page.getByRole('region', { name: 'Gmail' })).toContainText('Last successful check');

    // Connected, but no check has succeeded for hours: it does not claim to be watching.
    await page.goto(`${server()}/`);
    await gmail([JSON.stringify({ lastSuccessAt: Date.now() - 7 * 3_600_000, lastRunAt: Date.now() - 3_600_000 })]);
    await page.reload();
    await expect(panel()).toContainText('not checking');
    await expect(panel()).toContainText(/Last successful check (today|yesterday)\./);

    // Nothing recorded at all: the line says Gmail isn’t connected rather than implying it was read.
    await gmail(['--clear']);
    await page.reload();
    await expect(panel()).toContainText('Gmail isn’t connected');
    await expect(panel().getByRole('link', { name: 'Connect Gmail' })).toHaveAttribute('href', '/api/gmail/connect');
    await expect(panel().getByRole('link', { name: 'Reconnect Gmail' })).toHaveCount(0);
  } finally {
    await gmail(['--clear']);
    await forget(ids);
  }
});

test('a reply since the last visit is marked on Today and the board, and opening the job clears it', async ({ page }) => {
  const ids = await seedJobs('new-reply', ['Replymark Co']);
  const [id] = ids as [string];
  const mail = (args: string[]) =>
    run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', ...args], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });
  await mail([JSON.stringify([{ id: 'new-reply-mail', jobId: id, subject: 'Replymark Co interview', kind: 'interview' }])]);
  const waiting = page.getByRole('region', { name: /Waiting to hear/ });
  const waitingRow = () => waiting.getByRole('listitem').filter({ hasText: 'Replymark Co' });
  const boardCard = () => page.locator('.board .card').filter({ hasText: 'Replymark Co' });
  try {
    await page.goto(`${server()}/`);
    await expect(waitingRow().getByText('New reply')).toBeVisible();

    await page.goto(`${server()}/board?q=Replymark`);
    await expect(boardCard().getByText('New reply')).toBeVisible();
    // The marker is display only: the reply is still waiting and the status is untouched.
    expect(await statuses([id])).toEqual({ [id]: 'applied' });

    // Opening the job is the owner looking at it. The marker goes; the reply and the status stay.
    const marked = page.waitForResponse((response) => response.request().method() === 'POST'
      && new URL(response.url()).pathname === `/api/jobs/${id}/viewed`);
    await boardCard().getByRole('link', { name: /Replymark Co/ }).click();
    await marked;
    await expect(page.getByRole('heading', { name: 'Engineer' })).toBeVisible();

    // Back to the board, and a client-side trip to Today and back, all show it already cleared.
    await page.goBack();
    await expect(boardCard().getByText('New reply')).toHaveCount(0);
    const main = page.getByRole('navigation', { name: 'Main' });
    await main.getByRole('link', { name: 'Today' }).click();
    await expect(waitingRow().getByText('New reply')).toHaveCount(0);
    // The reply itself is untouched: it is still waiting to be checked, and the status is the same.
    await expect(page.getByRole('region', { name: /Replies to check \d/ })).toContainText('Replymark Co interview');
    await main.getByRole('link', { name: 'Jobs' }).click();
    await expect(boardCard().getByText('New reply')).toHaveCount(0);
    expect(await statuses([id])).toEqual({ [id]: 'applied' });
  } finally {
    await mail(['--delete', JSON.stringify(['new-reply-mail'])]);
    await forget(ids);
  }
});

test('a job’s filed emails link to Gmail from the job page', async ({ page }) => {
  const ids = await seedJobs('gmail-link', ['Mailco']);
  const [id] = ids as [string];
  const mail = [{
    id: 'gmail-link-mail', jobId: id, subject: 'Mailco | Your application', kind: 'rejected', state: 'accepted',
    from: 'Careers <jobs@mailco.example>', excerpt: 'Unfortunately we are not moving forward.',
  }];
  const emails = (args: string[]) =>
    run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', ...args], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });
  await emails([JSON.stringify(mail)]);
  try {
    await page.goto(`${server()}/jobs/${id}`);
    await page.getByText('Mailco | Your application').click();
    // No connected mailbox in this test: the link leaves account choice to Gmail.
    const open = page.getByRole('link', { name: 'Open in Gmail' });
    await expect(open).toHaveAttribute('href', 'https://mail.google.com/mail/#all/gmail-link-mail');
    await expect(open).toHaveAttribute('target', '_blank');
    await expect(page.getByRole('link', { name: 'Search Gmail' })).toHaveAttribute(
      'href', `https://mail.google.com/mail/#search/${encodeURIComponent('in:anywhere subject:"Mailco | Your application" from:jobs@mailco.example')}`,
    );
    await page.locator('.timeline').screenshot({ path: 'e2e/output/tools/job-page-gmail.png' });
  } finally {
    await emails(['--delete', JSON.stringify(['gmail-link-mail'])]);
    await forget(ids);
  }
});

test('date and status filters survive history navigation and limit a bulk move', async ({ page }) => {
  const prefix = 'filter-board';
  const recent = Date.now() - 3_600_000;
  const rows = [
    { id: `${prefix}-recent`, company: 'Filterco Recent', status: 'applied', appliedAt: recent },
    { id: `${prefix}-second`, company: 'Filterco Second', status: 'applied', appliedAt: recent - 60_000 },
    { id: `${prefix}-old`, company: 'Filterco Old', status: 'applied', appliedAt: recent - 42 * 86_400_000 },
    { id: `${prefix}-interview`, company: 'Filterco Interview', status: 'interviewing', appliedAt: recent },
  ];
  try {
    for (const row of rows) {
      await push({ kind: 'upsert', job: {
        ...row, title: 'Engineer', location: 'Berlin', url: '', urlKey: '', source: 'Email', notes: '',
        createdAt: row.appliedAt, updatedAt: recent, history: [{ status: row.status, at: row.appliedAt }],
      } });
    }
    await page.goto(`${server()}/board`);
    await page.getByLabel('Search jobs').fill('Filterco');
    await expect(page.getByText('4 of', { exact: false })).toBeVisible();

    await page.getByLabel('Select Filterco Old').check();
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await expect(page.getByLabel('Date range')).toBeVisible();
    await page.keyboard.press('/');
    await expect(page.getByLabel('Search jobs')).toBeFocused();
    await page.getByRole('checkbox', { name: 'Applied', exact: true }).check();
    await expect(page.getByLabel('Select Filterco Interview')).toHaveCount(0);
    await page.getByLabel('Date range').selectOption('7d');
    await expect(page.getByLabel('Select Filterco Old')).toHaveCount(0);
    await expect(page.getByText('1 selected')).toHaveCount(0);
    await expect(page).toHaveURL(/q=Filterco&status=applied&date=7d/);

    await page.goBack();
    await expect(page.getByLabel('Select Filterco Old')).toBeVisible();
    await page.goForward();
    await expect(page.getByLabel('Select Filterco Old')).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel('Search jobs')).toHaveValue('Filterco');

    // Leaving the list and coming back within the session brings the search and its results along.
    const main = page.getByRole('navigation', { name: 'Main' });
    await main.getByRole('link', { name: 'Today' }).click();
    await expect(page).toHaveURL(`${server()}/`);
    await main.getByRole('link', { name: 'Jobs' }).click();
    await expect(page.getByLabel('Search jobs')).toHaveValue('Filterco');
    await expect(page).toHaveURL(/q=Filterco/);
    await expect(page.getByLabel('Select Filterco Old')).toHaveCount(0);

    await page.getByLabel('Select Filterco Recent').check();
    await page.getByRole('button', { name: /^Select all \d+$/ }).click();
    await expect(page.getByText('2 selected')).toBeVisible();
    await page.getByLabel('Move selected jobs to').selectOption('interviewing');
    await expect(page.getByText('2 jobs moved to Interviewing.')).toBeVisible();
    await expect(page.getByText('No jobs match.')).toBeVisible();
    await expect.poll(() => statuses(rows.map((row) => row.id))).toEqual({
      'filter-board-recent': 'interviewing', 'filter-board-second': 'interviewing',
      'filter-board-old': 'applied', 'filter-board-interview': 'interviewing',
    });
  } finally {
    await forget(rows.map((row) => row.id));
  }
});

test('a search kept for the session stays gone once Back returns to the unfiltered list', async ({ page }) => {
  const ids = await seedJobs('view-session', ['Sessionco One', 'Sessionco Two']);
  const search = page.getByLabel('Search jobs');
  try {
    await page.goto(`${server()}/board`);
    await search.fill('Sessionco One');
    await expect(page).toHaveURL(/q=Sessionco/);

    // Back is the owner undoing the search: the list is clean now, and coming back later keeps it clean.
    await page.goBack();
    await expect(search).toHaveValue('');
    const main = page.getByRole('navigation', { name: 'Main' });
    await main.getByRole('link', { name: 'Today' }).click();
    await main.getByRole('link', { name: 'Jobs' }).click();
    await expect(search).toHaveValue('');
  } finally {
    await forget(ids);
  }
});

test('each job’s timeline keeps its own search', async ({ page }) => {
  const now = Date.now();
  const day = 86_400_000;
  const job = (id: string, company: string) => ({
    kind: 'upsert',
    job: {
      id, company, title: 'Engineer', location: '', url: '', urlKey: '', source: '', status: 'interviewing', notes: '',
      appliedAt: now - 4 * day, createdAt: now - 4 * day, updatedAt: now,
      history: [
        { status: 'applied', at: now - 4 * day }, { status: 'interviewing', at: now - 3 * day },
        { status: 'offer', at: now - 2 * day }, { status: 'interviewing', at: now - day },
      ],
    },
  });
  await push(job('timeline-a', 'Timeline Alpha'));
  await push(job('timeline-b', 'Timeline Bravo'));
  try {
    await page.goto(`${server()}/jobs/timeline-a`);
    await page.getByLabel('Search job history').fill('Offer');
    await expect(page).toHaveURL(/history-q=Offer/);

    // Another job's timeline is another list, so its search starts empty.
    await page.goto(`${server()}/jobs/timeline-b`);
    await expect(page.getByLabel('Search job history')).toHaveValue('');
    // And the first job still has its own.
    await page.goto(`${server()}/jobs/timeline-a`);
    await expect(page.getByLabel('Search job history')).toHaveValue('Offer');
  } finally {
    await forget(['timeline-a', 'timeline-b']);
  }
});

test('a failed bulk move restores cards and shows a dismissible notice', async ({ page }) => {
  const ids = await seedJobs('bulk-failure', ['Rollbackco One', 'Rollbackco Two']);
  try {
    await page.goto(`${server()}/board?q=Rollbackco`);
    await page.getByLabel('Select Rollbackco One').check();
    await page.getByRole('button', { name: /^Select all \d+$/ }).click();
    await page.route('**/board?*', (route) => route.request().headers()['next-action'] ? route.abort() : route.continue());
    await page.getByLabel('Move selected jobs to').selectOption('interviewing');
    await expect(page.getByText('That didn’t save. Check your connection and try again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dismiss' })).toBeVisible();
    await expect(stageCount(page, 'Applied')).toHaveText('2');
    await expect(stageCount(page, 'Interviewing')).toHaveText('0');
    expect(await statuses(ids)).toEqual(Object.fromEntries(ids.map((id) => [id, 'applied'])));
  } finally {
    await forget(ids);
  }
});

test('typing during a bulk move keeps its confirmation and saves the search afterward', async ({ page }) => {
  const ids = await seedJobs('bulk-typing', ['Typingco One', 'Typingco Two']);
  try {
    await page.goto(`${server()}/board`);
    await page.getByLabel('Select Typingco One').check();
    await expect(page.getByText('1 selected')).toBeVisible();

    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route('**/board', async (route) => {
      if (route.request().headers()['next-action']) {
        held.resolve();
        await release.promise;
      }
      await route.continue();
    });

    try {
      await page.getByLabel('Move selected jobs to').selectOption('interviewing');
      await held.promise;
      await page.getByLabel('Search jobs').fill('Typingco');
      await expect(page.getByLabel('Sort jobs')).toBeDisabled();
      await page.clock.install();
      await page.clock.runFor(250);
      await expect(page).toHaveURL(/\/board$/);
    } finally {
      release.resolve();
    }

    await expect(page.getByText('1 job moved to Interviewing.')).toBeVisible();
    await page.clock.runFor(250);
    await expect(page).toHaveURL(/q=Typingco/);
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    expect(await statuses(ids)).toEqual({ 'bulk-typing-0': 'interviewing', 'bulk-typing-1': 'applied' });
  } finally {
    await forget(ids);
  }
});

test('reviews a found application’s emails in place, without adding it', async ({ page }) => {
  const day = 86_400_000;
  const now = Date.now() - 7 * day;
  const found = [
    {
      id: 'e2e-found-old', company: 'Initech', role: 'Developer', subject: 'Your application', kind: 'received',
      state: 'found', from: 'Careers <jobs@initech.example>', excerpt: 'We received your application and will be in touch.',
      receivedAt: now, wordsKind: 'rejected', phrase: 'für andere * entschieden',
    },
    {
      id: 'e2e-found-new', company: 'Initech', role: 'Developer', subject: 'Initech | Your application', kind: 'rejected',
      state: 'found', from: 'Careers <jobs@initech.example>', excerpt: 'Unfortunately we are not moving forward.',
      receivedAt: now + day, wordsKind: 'rejected', phrase: 'not moving forward',
    },
    {
      id: 'e2e-found-blank', company: 'Hooli', role: 'Engineer', subject: 'Interview at Hooli', kind: 'interview',
      state: 'found', from: '', excerpt: '', receivedAt: now + 2 * day,
    },
  ];
  const mail = (args: string[]) =>
    run('pnpm', ['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-emails.ts', ...args], {
      cwd: root, env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
    });

  await mail([JSON.stringify(found)]);
  const release = Promise.withResolvers<void>();
  try {
    await page.goto(server());
    // Found applications set the headline, and the optional Gmail prompt comes after them.
    await expect(page.getByRole('heading', { name: '2 applications found in your email to review' })).toBeVisible();
    await expect(page.getByText('You’re all caught up')).toHaveCount(0);
    const lastFound = page.locator('form.reply').last();
    const prompt = page.locator('.prompt').filter({ has: page.getByRole('link', { name: 'Connect Gmail' }) });
    await expect(prompt).toBeVisible();
    expect(await prompt.evaluate((el, ref) => !!(ref.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING), await lastFound.elementHandle())).toBe(true);
    const card = page.locator('form.reply').filter({ has: page.getByText('Initech | Your application') });
    const blank = page.locator('form.reply').filter({ has: page.getByText('Interview at Hooli') });
    await expect(card.getByText('Word matching reads one of these emails differently.')).toBeVisible();
    // The explicit Add action does not depend on opening the review.
    await expect(card.getByRole('button', { name: 'Add as rejected' })).toBeEnabled();
    // The list stays narrow: no excerpt is on screen until the review is opened.
    await expect(card.getByText('We received your application')).toHaveCount(0);

    // Edits survive opening the review, which is not a confirmation.
    await card.getByLabel('Company').fill('Initech Labs');
    await page.route('**/*', async (route) => {
      if (route.request().headers()['next-action']) await release.promise;
      await route.continue();
    });
    await card.getByRole('button', { name: 'Review emails' }).click();
    await expect(card.getByText('Loading emails…')).toBeVisible();
    release.resolve();
    await expect(card.getByText('Sets status: rejected')).toBeVisible();
    await page.unroute('**/*');
    await expect(card.getByLabel('Company')).toHaveValue('Initech Labs');

    const items = card.locator('.evidence-item');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('Initech | Your application');
    await expect(items.nth(0)).toHaveAttribute('data-deciding', 'true');
    await expect(items.nth(1)).not.toHaveAttribute('data-deciding', 'true');
    await expect(items.nth(1)).toContainText('Word matching reads this as rejection');
    await expect(items.nth(1)).toContainText('für andere … entschieden');
    await expect(items.nth(1)).toContainText('We received your application');

    // No connected mailbox in this test: the link leaves account choice to Gmail.
    const link = items.nth(0).getByRole('link', { name: 'Open in Gmail' });
    await expect(link).toHaveAttribute('href', 'https://mail.google.com/mail/#all/e2e-found-new');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(items.nth(1).getByRole('link', { name: 'Search Gmail' })).toHaveAttribute(
      'href', `https://mail.google.com/mail/#search/${encodeURIComponent('in:anywhere subject:"Your application" from:jobs@initech.example')}`,
    );
    await page.context().route('https://mail.google.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Gmail</p>' }));
    const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await popup.waitForLoadState('domcontentloaded');
    expect(popup.url()).toBe('https://mail.google.com/mail/#all/e2e-found-new');
    await popup.close();
    await page.context().unroute('https://mail.google.com/**');
    // The review is still open, and the card was not submitted.
    await expect(card.getByText('Sets status: rejected')).toBeVisible();
    await expect(card).toBeVisible();

    await blank.getByRole('button', { name: 'Review email' }).click();
    await expect(blank.getByText('No excerpt was saved for this email.')).toBeVisible();
    await expect(blank.getByRole('link', { name: 'Open in Gmail' })).toHaveAttribute(
      'href', 'https://mail.google.com/mail/#all/e2e-found-blank',
    );

    // A narrow viewport keeps the evidence and its link readable.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const phone = page.locator('form.reply').filter({ has: page.getByText('Initech | Your application') });
    // The disclosure is a button, so the keyboard opens it too.
    await phone.getByRole('button', { name: 'Review emails' }).focus();
    await page.keyboard.press('Enter');
    await expect(phone.getByText('Sets status: rejected')).toBeVisible();
    await expect(phone.getByRole('link', { name: 'Open in Gmail' }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

    // Flagged cards stay out of the bulk Add.
    await phone.getByLabel(/Select Initech/).check();
    await expect(page.getByText('1 application won’t be added: no company name, or flagged.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add 0' })).toBeDisabled();

    // Nothing was added: after a reload the card is still waiting.
    await page.reload();
    await expect(page.locator('form.reply').filter({ has: page.getByText('Initech | Your application') })).toBeVisible();
  } finally {
    release.resolve();
    await mail(['--delete', JSON.stringify(found.map((row) => row.id))]);
  }
});
