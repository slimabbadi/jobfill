import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SyncMutation } from '../src/lib/sync-protocol';
import type { Application } from '../src/lib/types';

const { storage, read, alarm, fetchServer } = vi.hoisted(() => {
  const storage = new Map<string, unknown>();
  return {
    storage,
    read: vi.fn(async (key: string) => ({ [key]: structuredClone(storage.get(key)) })),
    alarm: vi.fn(),
    fetchServer: vi.fn(),
  };
});
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: {
      get: read,
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) storage.set(key, structuredClone(value));
      },
    } },
    alarms: { create: alarm },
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

it('runs Sync now once, refusing a second run while the first is in flight', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('syncState', { url: server, token, generation: 'g1', cursor: 0, queue: [] });
  let release!: (response: Response) => void;
  let calls = 0;
  fetchServer.mockImplementation(() => {
    calls++;
    return new Promise<Response>((resolve) => { release = resolve; });
  });

  const first = engine.syncNow();
  await vi.waitFor(() => expect(calls).toBe(1));
  await expect(engine.syncNow()).resolves.toEqual({ ok: false, busy: true });
  expect(calls).toBe(1);

  release(Response.json({ changes: [], cursor: 4, more: false }));
  await expect(first).resolves.toMatchObject({ ok: true });
  expect(storage.get('syncState')).toMatchObject({ cursor: 4 });
});

it('keeps automatic sync trying after many failures, with the real cause and capped backoff', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('syncState', {
    url: server, token, generation: 'g1', cursor: 0, queue: [], failures: engine.SYNC_RETRY_LIMIT + 4,
  });
  fetchServer.mockRejectedValue(new Error('offline'));

  await engine.kickSync();

  expect(fetchServer).toHaveBeenCalledTimes(1);
  const status = await engine.getSyncStatus();
  expect(status.error).toContain('Couldn’t reach');
  expect(status.error).not.toContain('stopped');
  expect(engine.isUnreachable(status)).toBe(true);
  // Ten failures in a row still schedule the capped 30-minute backoff.
  expect(alarm).toHaveBeenLastCalledWith('job-sync-retry', { when: now + 30 * 60_000 });
});

it('reports a successful Sync now even while a skipped-change notice is kept', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('syncState', {
    url: server, token, generation: 'g1', cursor: 0, queue: [], error: engine.SKIPPED_NOTICE,
  });
  fetchServer.mockResolvedValue(Response.json({ changes: [], cursor: 1, more: false }));

  await expect(engine.syncNow()).resolves.toEqual({ ok: true });
  // The notice survives the run, as master keeps it for the owner to read.
  expect(await engine.getSyncStatus()).toMatchObject({ error: expect.stringContaining('skipped') });
});

it('reports the retry limit while the backoff is still waiting', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('syncState', {
    url: server, token, generation: 'g1', cursor: 0, queue: [], failures: engine.SYNC_RETRY_LIMIT,
    retryAt: now + 60_000, error: 'Couldn’t reach the server.',
  });

  await expect(engine.syncNow()).resolves.toMatchObject({
    ok: false, waiting: true, retryAt: now + 60_000, error: expect.stringContaining('failed 5 times in a row'),
  });
  expect(fetchServer).not.toHaveBeenCalled();
});

it('reports the retry limit when a failed run reaches it', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('syncState', {
    url: server, token, generation: 'g1', cursor: 0, queue: [], failures: engine.SYNC_RETRY_LIMIT - 1,
  });
  fetchServer.mockRejectedValue(new Error('offline'));

  const result = await engine.syncNow();

  expect(result).toMatchObject({ ok: false, error: expect.stringContaining('failed 5 times in a row') });
  expect(alarm).toHaveBeenCalled();
});

it('keeps a failed outcome when a local edit starts a follow-up waiting iteration', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('syncState', { url: server, token, generation: 'g1', cursor: 0, queue: [] });
  let reject!: (error: Error) => void;
  let calls = 0;
  fetchServer.mockImplementationOnce(() => {
    calls++;
    return new Promise<Response>((_resolve, fail) => { reject = fail; });
  });

  const pending = engine.syncNow();
  await vi.waitFor(() => expect(calls).toBe(1));
  await engine.editLocalApplication({ kind: 'record', job, status: 'saved' });
  reject(new Error('offline'));

  await expect(pending).resolves.toMatchObject({ ok: false, error: expect.stringContaining('Couldn’t reach') });
  // The second iteration only saw the backoff the first failure created.
  expect(storage.get('syncState')).toMatchObject({ failures: 1 });
});

it('reports the backoff as waiting with the next try time, not a failure', async () => {
  const engine = await import('../src/lib/sync-client');
  storage.set('syncState', {
    url: server, token, generation: 'g1', cursor: 0, queue: [], failures: 2, retryAt: now + 60_000,
    error: 'Couldn’t reach the server. Check the address and your connection.',
  });

  await expect(engine.syncNow()).resolves.toEqual({ ok: false, waiting: true, retryAt: now + 60_000 });
  expect(fetchServer).not.toHaveBeenCalled();
  expect(alarm).toHaveBeenCalledWith('job-sync-retry', { when: now + 60_000 });
});
