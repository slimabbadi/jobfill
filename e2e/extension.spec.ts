import { expect, pullAllChanges, showLocalJobs, test, turnOnSync } from './fixtures';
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
