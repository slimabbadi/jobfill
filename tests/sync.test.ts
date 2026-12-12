import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SyncMutation } from '../src/lib/sync-protocol';
import type { Application } from '../src/lib/types';
import { DEFAULT_SETTINGS } from '../src/lib/types';

const { storage, read, alarm, fetchServer, background } = vi.hoisted(() => {
  const storage = new Map<string, unknown>();
  return {
    storage,
    read: vi.fn(async (key: string | null) => (key === null
      ? structuredClone(Object.fromEntries(storage))
      : { [key]: structuredClone(storage.get(key)) })),
    alarm: vi.fn(),
    fetchServer: vi.fn(),
    background: {} as Record<string, (message: Record<string, unknown>) => Promise<unknown>>,
  };
});
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: {
      get: read,
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) storage.set(key, structuredClone(value));
      },
      remove: async (keys: string | string[]) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) storage.delete(key);
      },
    } },
    alarms: { create: alarm },
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => background[String(message.type)]!(structuredClone(message)),
    },
  },
}));

const server = 'https://jobs.example.com';
const token = 'x'.repeat(43);
const originalEpoch = 'c0c0259c-cffe-412b-8a35-582c21a7b037';
const restoredEpoch = 'e56a529b-eebc-461d-9e12-3323fe1bdbb3';
const job = { company: 'Acme', title: 'Developer', location: '', url: '', urlKey: '', source: '' };
let now: number;

beforeEach(() => {
  storage.clear();
  read.mockClear();
  alarm.mockReset();
  fetchServer.mockReset();
  now = 100_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.stubGlobal('fetch', fetchServer);
  vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps working locally with sync off', async () => {
  const { editLocalApplication, getSyncStatus, kickSync } = await import('../src/lib/sync-client');
  const saved = await editLocalApplication({ kind: 'record', job, status: 'saved' });
  await kickSync();
  expect(saved).toMatchObject({ status: 'saved' });
  expect(await getSyncStatus()).toMatchObject({ enabled: false, pending: 0 });
  expect(fetchServer).not.toHaveBeenCalled();
});

it('records a successful idle poll without reading the local application list', async () => {
  const engine = await import('../src/lib/sync-client');
  fetchServer.mockImplementation(async (url: URL) => Response.json({
    changes: [], cursor: Number(url.searchParams.get('cursor')), more: false, epoch: originalEpoch,
  }));
  await engine.configureSync(server, token);
  await engine.kickSync();
  read.mockClear();
  fetchServer.mockClear();
  now += 300_000;

  await engine.kickSync();

  expect(fetchServer).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalledWith('applications');
  expect(await engine.getSyncStatus()).toMatchObject({ lastSync: now, pending: 0 });
});

it('persists offline saves, statuses and deletes across worker restarts and retries with backoff', async () => {
  fetchServer.mockRejectedValue(new Error('offline'));
  let engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'saved' });
  if (!saved) throw new Error('Expected the offline job to be saved');
  await engine.editLocalApplication({ kind: 'update', id: saved.id, patch: { status: 'applied' } });
  await engine.editLocalApplication({ kind: 'delete', id: saved.id });
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 3, error: expect.stringContaining('Couldn’t reach') });
  expect(alarm).toHaveBeenLastCalledWith('job-sync-retry', { when: now + 30_000 });
  expect(storage.get('applications')).toEqual([]);

  vi.resetModules();
  engine = await import('../src/lib/sync-client');
  now += 20_000;
  await engine.kickSync();
  expect(fetchServer).toHaveBeenCalledTimes(1);

  now += 10_000;
  await engine.kickSync();
  expect(alarm).toHaveBeenLastCalledWith('job-sync-retry', { when: now + 60_000 });
  now += 60_000;
  const pushed: SyncMutation[] = [];
  const canonical = { ...saved, id: 'server-job' };
  const remote: Application = { ...saved, company: 'Other', id: 'different-job', status: 'offer' };
  fetchServer.mockImplementation(async (url: URL, init: RequestInit) => {
    expect(url.origin).toBe(server);
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${token}` });
    if (init.method === 'POST') {
      const sent: SyncMutation = JSON.parse(String(init.body));
      pushed.push(sent);
      if (sent.kind === 'delete') return Response.json({ kind: 'delete', id: canonical.id });
      return Response.json({ kind: 'upsert', job: canonical });
    }
    return Response.json({ changes: [{ kind: 'upsert', job: remote }], cursor: 9, more: false });
  });
  await engine.kickSync();
  expect(pushed).toMatchObject([
    { kind: 'upsert', job: { id: saved.id, status: 'saved' } },
    { kind: 'upsert', job: { id: canonical.id, status: 'applied' } },
    { kind: 'delete', id: canonical.id },
  ]);
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0, lastSync: now, error: undefined });
  expect(storage.get('applications')).toEqual([remote]);

  fetchServer.mockClear();
  await engine.kickSync();
  expect(fetchServer.mock.calls[0]?.[0].searchParams.get('cursor')).toBe('9');
});

it('skips a change the server refuses instead of blocking the changes after it', async () => {
  fetchServer.mockRejectedValue(new Error('offline'));
  const engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  const bad = await engine.editLocalApplication({ kind: 'record', job: { ...job, company: 'Bad' }, status: 'saved' });
  const good = await engine.editLocalApplication({ kind: 'record', job: { ...job, company: 'Good' }, status: 'saved' });
  if (!bad || !good) throw new Error('Expected both jobs to be saved');

  now += 60_000;
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({ changes: [], cursor: 1, more: false });
    const sent: SyncMutation = JSON.parse(String(init.body));
    if (sent.kind === 'upsert' && sent.job.company === 'Bad') return new Response(null, { status: 400 });
    return Response.json(sent);
  });
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0, error: expect.stringContaining('skipped') });
  expect(alarm).not.toHaveBeenCalledWith('job-sync-retry', { when: now + 30_000 });
});

it('treats a 404 on a pull as a server problem, not a skipped change', async () => {
  fetchServer.mockResolvedValue(new Response(null, { status: 404 }));
  const engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ error: expect.stringContaining('couldn’t sync') });
});

it('keeps the cursor for the same epoch after reconfiguring sync', async () => {
  const { configureSync, editLocalApplication, kickSync, pauseSync } = await import('../src/lib/sync-client');
  await editLocalApplication({ kind: 'record', job, status: 'saved' });
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? Response.json(JSON.parse(String(init.body)))
      : Response.json({ changes: [], cursor: 9, more: false, epoch: originalEpoch }));
  await configureSync(server, token);
  await kickSync();
  expect(fetchServer.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);

  await pauseSync();
  fetchServer.mockClear();
  await configureSync(server, token);
  await kickSync();
  expect(fetchServer).toHaveBeenCalled();
  for (const [url, init] of fetchServer.mock.calls) {
    expect(init.method).toBe('GET');
    expect(url.searchParams.get('cursor')).toBe('9');
  }
  expect(storage.get('syncState')).toMatchObject({ cursor: 9, epoch: originalEpoch, queue: [] });
});

it('persists the reset cursor and requeues acknowledged local jobs when the server epoch changes', async () => {
  let engine = await import('../src/lib/sync-client');
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'applied' });
  if (!saved) throw new Error('Expected the local job to be saved');
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? Response.json(JSON.parse(String(init.body)))
      : Response.json({ changes: [], cursor: 9, more: false, epoch: originalEpoch }));
  await engine.configureSync(server, token);
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0 });

  fetchServer.mockClear();
  fetchServer.mockImplementation(async (url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? new Response(null, { status: 503 })
      : Response.json({ changes: [], cursor: Number(url.searchParams.get('cursor')), more: false, epoch: restoredEpoch }));
  await engine.kickSync();
  expect(fetchServer.mock.calls[0]?.[0].searchParams.get('cursor')).toBe('9');
  expect(storage.get('syncState')).toMatchObject({
    cursor: 0, epoch: restoredEpoch, queue: [{ kind: 'upsert', job: saved }],
  });

  vi.resetModules();
  engine = await import('../src/lib/sync-client');
  now += 30_000;
  const recovered = { ...saved, id: 'restored-server-job', company: 'Other' };
  fetchServer.mockClear();
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? Response.json(JSON.parse(String(init.body)))
      : Response.json({
        changes: [{ kind: 'upsert', job: recovered }], cursor: 2, more: false, epoch: restoredEpoch,
      }));
  await engine.kickSync();
  const pulls = fetchServer.mock.calls.filter(([, init]) => init.method === 'GET');
  const pushes = fetchServer.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(pulls.map(([url]) => url.searchParams.get('cursor'))).toEqual(['0', '0']);
  expect(pushes.map(([, init]) => JSON.parse(init.body))).toEqual([{ kind: 'upsert', job: saved }]);
  expect(storage.get('applications')).toEqual([saved, recovered]);
  expect(storage.get('syncState')).toMatchObject({ cursor: 2, epoch: restoredEpoch, queue: [] });
});

it('detects a restore before pushing pending changes and keeps those changes behind the replay', async () => {
  const engine = await import('../src/lib/sync-client');
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'saved' });
  const removed = await engine.editLocalApplication({ kind: 'record', job: { ...job, title: 'Engineer' }, status: 'saved' });
  if (!saved || !removed) throw new Error('Expected both local jobs to be saved');
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? Response.json(JSON.parse(String(init.body)))
      : Response.json({ changes: [], cursor: 9, more: false, epoch: originalEpoch }));
  await engine.configureSync(server, token);
  await engine.kickSync();
  await engine.pauseSync();
  await engine.editLocalApplication({ kind: 'delete', id: removed.id });

  fetchServer.mockClear();
  fetchServer.mockImplementation(async (url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? Response.json(JSON.parse(String(init.body)))
      : Response.json({ changes: [], cursor: Number(url.searchParams.get('cursor')), more: false, epoch: restoredEpoch }));
  await engine.configureSync(server, token);
  await engine.kickSync();
  expect(fetchServer.mock.calls[0]?.[1].method).toBe('GET');
  const pushes = fetchServer.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(pushes.map(([, init]) => JSON.parse(init.body))).toMatchObject([
    { kind: 'upsert', job: { id: saved.id } },
    { kind: 'delete', id: removed.id },
  ]);
  expect(storage.get('applications')).toEqual([saved]);
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0 });
});

it('builds server links only from the stored address, and only while sync is on', async () => {
  const engine = await import('../src/lib/sync-client');
  fetchServer.mockRejectedValue(new Error('offline'));
  expect(engine.serverLink(await engine.getSyncStatus(), '/board')).toBeUndefined();

  await engine.configureSync(`${server}/`, token);
  const status = await engine.getSyncStatus();
  expect(engine.serverLink(status, '/board')).toBe(`${server}/board`);
  expect(engine.serverLink(status, '/')).toBe(`${server}/`);
  expect(engine.serverLink({ ...status, url: 'https://evil.example.net/path?x=1' }, '/board')).toBeUndefined();
  expect(engine.serverLink({ ...status, url: 'http://jobs.example.com' }, '/board')).toBeUndefined();
  expect(engine.serverLink({ ...status, enabled: false }, '/board')).toBeUndefined();

  await engine.pauseSync();
  expect(engine.serverLink(await engine.getSyncStatus(), '/board')).toBeUndefined();
});

it('links a job on the server only once its id is the server’s', async () => {
  const engine = await import('../src/lib/sync-client');
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? Response.json({ kind: 'upsert', job: { ...JSON.parse(String(init.body)).job, id: 'server job/1' } })
      : Response.json({ changes: [], cursor: 1, more: false }));
  await engine.configureSync(server, token);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'saved' });
  if (!saved) throw new Error('Expected the job to be saved');
  expect(engine.serverJobLink(await engine.getSyncStatus(), saved.id)).toBeUndefined();

  await engine.kickSync();
  const [synced] = storage.get('applications') as Application[];
  if (!synced) throw new Error('Expected the synced job');
  expect(synced.id).toBe('server job/1');
  expect(engine.serverJobLink(await engine.getSyncStatus(), synced.id)).toBe(`${server}/jobs/server%20job%2F1`);
});

it('reports an unreachable server from the stored error, and clears it after a good sync', async () => {
  const engine = await import('../src/lib/sync-client');
  fetchServer.mockRejectedValue(new Error('offline'));
  await engine.configureSync(server, token);
  await engine.kickSync();
  expect(engine.isUnreachable(await engine.getSyncStatus())).toBe(true);

  fetchServer.mockResolvedValue(Response.json({ changes: [], cursor: 1, more: false }));
  now += 60_000;
  await engine.kickSync();
  expect(engine.isUnreachable(await engine.getSyncStatus())).toBe(false);

  fetchServer.mockResolvedValue(new Response('no', { status: 401 }));
  await engine.editLocalApplication({ kind: 'record', job, status: 'saved' });
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ error: expect.stringContaining('rejected') });
  expect(engine.isUnreachable(await engine.getSyncStatus())).toBe(false);
});

it('reports a server behind a proxy that is down as unreachable and pushes the queued change once it is back', async () => {
  const engine = await import('../src/lib/sync-client');
  // Cloudflare's reply while the tunnel to a restarting Pi is down.
  fetchServer.mockImplementation(async () => new Response('<html>Error 1033</html>', { status: 530 }));
  await engine.configureSync(server, token);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'applied' });
  await engine.kickSync();
  const down = await engine.getSyncStatus();
  expect(down).toMatchObject({ pending: 1, error: expect.stringContaining('isn’t responding') });
  expect(engine.isUnreachable(down)).toBe(true);
  expect(alarm).toHaveBeenLastCalledWith('job-sync-retry', { when: now + 30_000 });

  now += 30_000;
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST'
      ? Response.json(JSON.parse(String(init.body)))
      : Response.json({ changes: [], cursor: 1, more: false }));
  await engine.kickSync();
  const pushes = fetchServer.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(pushes.map(([, init]) => JSON.parse(init.body))).toEqual([{ kind: 'upsert', job: saved }]);
  const back = await engine.getSyncStatus();
  expect(back).toMatchObject({ pending: 0, error: undefined });
  expect(engine.isUnreachable(back)).toBe(false);
});

const variant = {
  id: '6f2c1f3e-1a2b-4c3d-8e9f-0a1b2c3d4e5f', name: 'Backend, English', fileName: 'cv-en.pdf',
  type: 'application/pdf', size: 10, createdAt: 1, updatedAt: 1,
};

it('pushes a job without any variant data, key for key, with the default settings', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('variants', [variant]);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'applied', variantId: variant.id });
  if (!saved) throw new Error('Expected the job to be saved');
  expect(storage.get('variantLinks')).toMatchObject({ [saved.id]: { variantId: variant.id, source: 'chosen' } });

  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => init.method === 'POST'
    ? Response.json(JSON.parse(String(init.body)))
    : Response.json({ changes: [], cursor: 1, more: false }));
  await engine.configureSync(server, token);
  await engine.kickSync();

  const push = fetchServer.mock.calls.find(([, init]) => init.method === 'POST');
  if (!push) throw new Error('Expected the job to be pushed');
  const sent = JSON.parse(String(push[1].body));
  // Today's shape, key for key: the local variant link adds nothing to a sync payload.
  expect(Object.keys(sent.job).sort()).toEqual([
    'appliedAt', 'company', 'createdAt', 'history', 'id', 'location', 'notes', 'source', 'status',
    'title', 'updatedAt', 'url', 'urlKey',
  ]);
  expect(sent).toEqual({ kind: 'upsert', job: saved });
  expect(JSON.stringify(sent)).not.toContain(variant.id);
  expect(JSON.stringify(sent)).not.toContain(variant.name);
  expect('variantSync' in DEFAULT_SETTINGS).toBe(false);
});

it('gives a job that arrives by pull no invented variant link', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('variants', [variant]);
  const remote: Application = {
    id: 'server-job', ...job, status: 'applied', appliedAt: 5, createdAt: 1, updatedAt: 5, notes: '', history: [],
  };
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => init.method === 'POST'
    ? Response.json(JSON.parse(String(init.body)))
    : Response.json({ changes: [{ kind: 'upsert', job: remote }], cursor: 1, more: false }));
  await engine.configureSync(server, token);
  await engine.kickSync();
  expect(storage.get('applications')).toEqual([remote]);
  expect(storage.get('variantLinks') ?? {}).toEqual({});
});

it('moves a variant link to the server’s id when a push renames the job', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('variants', [variant]);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'applied', variantId: variant.id });
  if (!saved) throw new Error('Expected the job to be saved');
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({ changes: [], cursor: 1, more: false });
    const sent: SyncMutation = JSON.parse(String(init.body));
    return Response.json({ kind: 'upsert', job: { ...(sent.kind === 'upsert' ? sent.job : saved), id: 'server job/1' } });
  });
  await engine.configureSync(server, token);
  await engine.kickSync();
  const links = storage.get('variantLinks') as Record<string, { variantId: string }>;
  expect(links['server job/1']).toMatchObject({ variantId: variant.id });
  expect(links[saved.id]).toBeUndefined();
});

it('drops a variant link when the server deletes the job', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('variants', [variant]);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'applied', variantId: variant.id });
  if (!saved) throw new Error('Expected the job to be saved');
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => init.method === 'POST'
    ? Response.json(JSON.parse(String(init.body)))
    : Response.json({ changes: [], cursor: 1, more: false }));
  await engine.configureSync(server, token);
  await engine.kickSync();
  expect(storage.get('variantLinks')).toMatchObject({ [saved.id]: { variantId: variant.id } });

  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => init.method === 'POST'
    ? Response.json(JSON.parse(String(init.body)))
    : Response.json({ changes: [{ kind: 'delete', id: saved.id }], cursor: 2, more: false }));
  await engine.kickSync();
  expect(storage.get('applications')).toEqual([]);
  expect(storage.get('variantLinks')).toEqual({});
});

it('drops a variant link when a pushed delete comes back under the server’s id', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('variants', [variant]);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'applied', variantId: variant.id });
  if (!saved) throw new Error('Expected the job to be saved');
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({ changes: [], cursor: 1, more: false });
    const sent: SyncMutation = JSON.parse(String(init.body));
    if (sent.kind === 'delete') return Response.json({ kind: 'delete', id: `server-${sent.id}` });
    if (sent.kind !== 'upsert') return Response.json(sent);
    return Response.json({ kind: 'upsert', job: { ...sent.job, id: `server-${sent.job.id}` } });
  });
  await engine.configureSync(server, token);
  await engine.kickSync();
  const serverId = `server-${saved.id}`;
  expect(storage.get('variantLinks')).toMatchObject({ [serverId]: { variantId: variant.id } });

  await engine.editLocalApplication({ kind: 'delete', id: serverId });
  await engine.kickSync();
  expect(storage.get('applications')).toEqual([]);
  expect(storage.get('variantLinks')).toEqual({});
});

it('restores variant files in the same write and keeps merging jobs when sync has state', async () => {
  const engine = await import('../src/lib/sync-client');
  const { restoreJson } = await import('../src/lib/backup');
  background['restore-backup'] = (message) => engine.restoreLocalBackup(message.data as never);
  // Configure sync first: the restore then takes the merge path instead of replacing the job list.
  fetchServer.mockRejectedValue(new Error('offline'));
  await engine.configureSync(server, token);

  const local: Application = {
    id: 'local-job', ...job, status: 'applied', appliedAt: 10, createdAt: 1, updatedAt: 10, notes: '', history: [],
  };
  const newer: Application = { ...local, id: 'restored-job', company: 'Beta', updatedAt: 20 };
  const older: Application = { ...local, company: 'Older copy', updatedAt: 5 };
  storage.set('applications', [local]);

  const variantId = '6f2c1f3e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
  const text = JSON.stringify({
    format: 'jobfill-backup',
    version: 2,
    applications: [older, newer],
    variants: [{
      ...variant, id: variantId, size: 3, deletedAt: null,
      file: { name: 'cv-en.pdf', type: 'application/pdf', size: 3, dataUrl: 'data:application/pdf;base64,AAAA' },
    }],
    variantLinks: { 'restored-job': { variantId, at: 300, source: 'chosen', corrections: [] } },
  });

  await expect(restoreJson(text)).resolves.toEqual({ applications: 2, answers: 0, variants: 1, links: 1 });
  // The newer local copy wins, the restored job is added, and the variant and its bytes land together.
  expect(storage.get('applications')).toEqual([local, newer]);
  expect(storage.get(`variant:${variantId}`)).toEqual({
    name: 'cv-en.pdf', type: 'application/pdf', size: 3, dataUrl: 'data:application/pdf;base64,AAAA',
  });
  expect(storage.get('variantLinks')).toEqual({ 'restored-job': { variantId, at: 300, source: 'chosen', corrections: [] } });
  expect(storage.get('syncState')).toMatchObject({ url: server, token });
});

/** A version 2 backup file as Settings hands it to the background. */
const backupTextV2 = (data: Record<string, unknown>) => JSON.stringify({ format: 'jobfill-backup', version: 2, ...data });

it('keeps the link of a local job the backup doesn’t contain', async () => {
  const engine = await import('../src/lib/sync-client');
  const { restoreJson } = await import('../src/lib/backup');
  background['restore-backup'] = (message) => engine.restoreLocalBackup(message.data as never);
  fetchServer.mockRejectedValue(new Error('offline'));
  await engine.configureSync(server, token);
  storage.set('variants', [variant]);
  const local = await engine.editLocalApplication({ kind: 'record', job, status: 'applied', variantId: variant.id });
  if (!local) throw new Error('Expected the local job to be saved');

  const remote: Application = {
    id: 'remote-job', ...job, title: 'Other', status: 'applied', appliedAt: 5, createdAt: 1, updatedAt: 5,
    notes: '', history: [],
  };
  await restoreJson(backupTextV2({ applications: [remote] }));

  expect(storage.get('applications')).toEqual([local, remote]);
  expect(storage.get('variantLinks')).toMatchObject({
    [local.id]: { variantId: variant.id, source: 'chosen', corrections: [] },
  });
});

it('keeps the local link of a job the backup would replace with an older copy', async () => {
  const engine = await import('../src/lib/sync-client');
  const { restoreJson } = await import('../src/lib/backup');
  background['restore-backup'] = (message) => engine.restoreLocalBackup(message.data as never);
  fetchServer.mockRejectedValue(new Error('offline'));
  await engine.configureSync(server, token);
  storage.set('variants', [variant]);
  const local = await engine.editLocalApplication({ kind: 'record', job, status: 'applied', variantId: variant.id });
  if (!local) throw new Error('Expected the local job to be saved');

  const older = { ...local, updatedAt: local.updatedAt - 10 };
  const otherVariant = 'f1e2d3c4-b5a6-4978-8a9b-0c1d2e3f4a5b';
  await restoreJson(backupTextV2({
    applications: [older],
    variantLinks: { [local.id]: { variantId: otherVariant, at: 1, source: 'chosen', corrections: [] } },
  }));

  expect(storage.get('applications')).toEqual([local]);
  expect(storage.get('variantLinks')).toMatchObject({
    [local.id]: { variantId: variant.id, at: local.updatedAt, source: 'chosen' },
  });
});
