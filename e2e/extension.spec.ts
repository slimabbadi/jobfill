import { expect, showLocalJobs, test, turnOnSync } from './fixtures';
import { seedJob, seedMutation } from './seed';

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
    const response = await fetch(`${server}/api/sync?cursor=0`, { headers: { authorization: `Bearer ${token}` } });
    const { changes } = (await response.json()) as { changes: { kind: string; job?: { company: string; title: string } }[] };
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
