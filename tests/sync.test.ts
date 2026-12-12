import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest';
import type { z } from 'zod/mini';
import { syncApplication, syncChange, syncMutation, syncPull } from '../src/lib/sync-protocol';
import type { SyncMutation } from '../src/lib/sync-protocol';
import type { Application } from '../src/lib/types';
import {
  SYNC_CHANGE_KEYS, SYNC_HISTORY_KEYS, SYNC_JOB_KEYS, SYNC_MUTATION_KEYS, SYNC_PULL_KEYS,
} from '../src/lib/sync-contract';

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

const keysOf = (value: object) => Object.keys(value).sort();
const variants = (union: { def: { options: readonly { shape: object }[] } }) =>
  Object.fromEntries(union.def.options.map((option) => {
    const { kind, ...rest } = option.shape as { kind: { def: { values: string[] } } };
    return [kind.def.values[0], keysOf({ kind, ...rest })];
  }));

it('pins the keys the sync protocol sends and accepts, so a new field needs PRODUCT.md and src/lib/sync-contract.ts', () => {
  expect(keysOf(syncApplication.shape)).toEqual(SYNC_JOB_KEYS);
  expect(keysOf(syncApplication.shape.history.def.element.shape)).toEqual(SYNC_HISTORY_KEYS);
  expect(variants(syncMutation)).toEqual(SYNC_MUTATION_KEYS);
  expect(variants(syncChange)).toEqual(SYNC_CHANGE_KEYS);
  expect(keysOf(syncPull.shape)).toEqual(SYNC_PULL_KEYS);
});

it('sends only the pinned keys over the wire, for a saved job, a status change and a delete', async () => {
  fetchServer.mockRejectedValue(new Error('offline'));
  const engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  const saved = await engine.editLocalApplication({
    kind: 'record', job: { ...job, url: 'https://example.com/job', urlKey: 'example.com/job' }, status: 'saved',
  });
  if (!saved) throw new Error('Expected the job to be saved');
  await engine.editLocalApplication({ kind: 'update', id: saved.id, patch: { status: 'applied', notes: 'Spoke to Sam' } });
  await engine.editLocalApplication({ kind: 'delete', id: saved.id });

  now += 60_000;
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST' ? Response.json(JSON.parse(String(init.body))) : Response.json({ changes: [], cursor: 1, more: false }));
  await engine.kickSync();

  const bodies: Record<string, any>[] = fetchServer.mock.calls
    .filter(([, init]) => init.method === 'POST')
    .map(([, init]) => JSON.parse(String(init.body)));
  expect(bodies.map((body) => body.kind)).toEqual(['upsert', 'upsert', 'delete']);
  for (const body of bodies) {
    expect(keysOf(body)).toEqual(SYNC_MUTATION_KEYS[body.kind as keyof typeof SYNC_MUTATION_KEYS]);
    if (!body.job) continue;
    // JSON drops an undefined appliedAt, so a job that was never applied has no such key.
    expect(keysOf(body.job)).toEqual(SYNC_JOB_KEYS.filter((key) => key !== 'appliedAt' || 'appliedAt' in body.job));
    for (const event of body.job.history) expect(keysOf(event)).toEqual(SYNC_HISTORY_KEYS);
  }
});

it('keeps scheduling and attempting automatic sync after many consecutive failures, with the backoff capped', async () => {
  fetchServer.mockRejectedValue(new Error('offline'));
  const engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  const delays: number[] = [];

  for (let failure = 1; failure <= 60; failure++) {
    const calls = fetchServer.mock.calls.length;
    alarm.mockClear();
    await engine.kickSync();
    expect(fetchServer.mock.calls.length, `attempt ${failure} reached the server`).toBeGreaterThan(calls);
    const [name, { when }] = alarm.mock.lastCall as [string, { when: number }];
    expect(name).toBe('job-sync-retry');
    delays.push(when - now);
    // The retry alarm fires: the periodic path calls kickSync again at the time it asked for.
    now = when;
  }

  expect(delays[0]).toBe(30_000);
  expect(delays[1]).toBe(60_000);
  expect(Math.max(...delays)).toBe(30 * 60_000);
  expect(delays.slice(-20).every((delay) => delay === 30 * 60_000)).toBe(true);

  // The periodic alarm firing early, before the backoff has passed, schedules the retry instead of hammering.
  await engine.kickSync();
  const retryAt = now + 30 * 60_000;
  const calls = fetchServer.mock.calls.length;
  now += 60_000;
  await engine.kickSync();
  expect(fetchServer.mock.calls.length).toBe(calls);
  expect(alarm).toHaveBeenLastCalledWith('job-sync-retry', { when: retryAt });

  // And once the server is back, the next run syncs and clears the failure state.
  now = retryAt;
  fetchServer.mockResolvedValue(Response.json({ changes: [], cursor: 1, more: false }));
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ lastSync: now, error: undefined });
  expect(storage.get('syncState')).toMatchObject({ failures: undefined, retryAt: undefined });
});

it('strips keys outside the protocol from a pushed job, whether stored or added by an edit', async () => {
  fetchServer.mockRejectedValue(new Error('offline'));
  const engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'saved' });
  if (!saved) throw new Error('Expected the job to be saved');
  await engine.editLocalApplication({
    kind: 'update', id: saved.id, patch: { notes: 'kept', typedText: 'PATCH SECRET' } as Partial<Application>,
  });
  await engine.kickSync();
  const state = storage.get('syncState') as { queue: { job: object }[] };
  state.queue.push({ kind: 'upsert', job: { ...saved, typedText: 'STORED SECRET' } } as never);

  now += 60_000;
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST' ? Response.json(JSON.parse(String(init.body))) : Response.json({ changes: [], cursor: 1, more: false }));
  await engine.kickSync();

  const bodies = fetchServer.mock.calls.filter(([, init]) => init.method === 'POST').map(([, init]) => String(init.body));
  expect(bodies).toHaveLength(3);
  for (const body of bodies) expect(body).not.toMatch(/typedText|SECRET/);
  const [, edited] = bodies.map((body) => JSON.parse(body));
  expect(keysOf(edited.job)).toEqual(SYNC_JOB_KEYS.filter((key) => key !== 'appliedAt'));
  expect(edited.job.notes).toBe('kept');
});

it('skips a change the protocol rejects without sending it, and carries on with the next', async () => {
  fetchServer.mockRejectedValue(new Error('offline'));
  const engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  await engine.editLocalApplication({ kind: 'record', job: { ...job, company: 'Huge' }, status: 'saved' });
  const good = await engine.editLocalApplication({ kind: 'record', job: { ...job, company: 'Fine' }, status: 'saved' });
  await engine.kickSync();
  const state = storage.get('syncState') as { queue: { job: { notes: string } }[] };
  state.queue[0]!.job.notes = 'x'.repeat(20_001);

  now += 60_000;
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) =>
    init.method === 'POST' ? Response.json(JSON.parse(String(init.body))) : Response.json({ changes: [], cursor: 1, more: false }));
  await engine.kickSync();

  const pushed = fetchServer.mock.calls.filter(([, init]) => init.method === 'POST').map(([, init]) => JSON.parse(String(init.body)));
  expect(pushed).toMatchObject([{ kind: 'upsert', job: { id: good?.id, company: 'Fine' } }]);
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0, error: expect.stringContaining('skipped') });
});

/** Application keys that stay in the browser. Every other key must be in the sync protocol, and so in PRODUCT.md. */
const LOCAL_ONLY_KEYS = [] as const satisfies readonly (keyof Application)[];

it('classifies every Application key as synced or local-only', () => {
  // Checked by tsc: a key added to Application or to the protocol alone makes `pnpm typecheck` fail until it is
  // either in both or listed in LOCAL_ONLY_KEYS with a reason.
  expectTypeOf<Exclude<keyof Application, (typeof LOCAL_ONLY_KEYS)[number]>>()
    .toEqualTypeOf<keyof z.infer<typeof syncApplication>>();
  for (const key of LOCAL_ONLY_KEYS) expect(SYNC_JOB_KEYS).not.toContain(key);
});

/** A server that answers pulls with `changes` and echoes every push. */
const online = (epoch: string | undefined, changes: unknown[] = []) => async (_url: URL, init: RequestInit) =>
  init.method === 'POST'
    ? Response.json(JSON.parse(String(init.body)))
    : Response.json({ changes, cursor: 2, more: false, epoch });
const posts = () => fetchServer.mock.calls.filter(([, init]) => init.method === 'POST').map(([, init]) => JSON.parse(String(init.body)));

// With an epoch the queue is preceded by a pull; an older server without one goes straight to the push.
it.each([originalEpoch, undefined])('keeps a rejected edit queued while offline, then keeps the text and names the job (epoch %s)', async (epoch) => {
  let engine = await import('../src/lib/sync-client');
  fetchServer.mockImplementation(online(epoch));
  await engine.configureSync(server, token);
  const saved = await engine.editLocalApplication({ kind: 'record', job, status: 'saved' });
  if (!saved) throw new Error('Expected the job to be saved');
  await engine.kickSync();

  fetchServer.mockRejectedValue(new Error('offline'));
  const notes = 'n'.repeat(20_001);
  await engine.editLocalApplication({ kind: 'update', id: saved.id, patch: { notes } });
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 1, error: expect.stringContaining('Couldn’t reach') });
  expect((storage.get('applications') as Application[])[0]?.notes).toBe(notes);

  // Reconnect after a restart: the server still holds the old copy, and offers it.
  vi.resetModules();
  engine = await import('../src/lib/sync-client');
  now += 60_000;
  fetchServer.mockClear();
  fetchServer.mockImplementation(online(epoch, [{ kind: 'upsert', job: saved }]));
  await engine.kickSync();
  expect(posts()).toEqual([]);
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0, error: expect.stringContaining('Acme – Developer') });
  expect((storage.get('applications') as Application[])[0]?.notes).toBe(notes);

  // The notice outlives a failed pull, another restart and a good sync.
  fetchServer.mockRejectedValue(new Error('offline'));
  await engine.kickSync();
  vi.resetModules();
  engine = await import('../src/lib/sync-client');
  now += 60_000;
  fetchServer.mockImplementation(online(epoch, [{ kind: 'upsert', job: saved }]));
  await engine.kickSync();
  expect((await engine.getSyncStatus()).error).toContain('Acme – Developer');
  expect((storage.get('applications') as Application[])[0]?.notes).toBe(notes);

  // Later valid changes still sync, and don't clear another job's notice.
  fetchServer.mockClear();
  const other = await engine.editLocalApplication({ kind: 'record', job: { ...job, company: 'Other' }, status: 'saved' });
  await engine.kickSync();
  expect(posts()).toMatchObject([{ kind: 'upsert', job: { id: other?.id } }]);
  expect((await engine.getSyncStatus()).error).toContain('Acme – Developer');

  // Fixing the job sends it and clears the notice.
  fetchServer.mockClear();
  await engine.editLocalApplication({ kind: 'update', id: saved.id, patch: { notes: 'short' } });
  await engine.kickSync();
  expect(posts()).toMatchObject([{ kind: 'upsert', job: { id: saved.id, notes: 'short' } }]);
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0, error: undefined });
});

it('records the skip in the same write that drops the change, even when the next pull fails', async () => {
  fetchServer.mockRejectedValue(new Error('offline'));
  const engine = await import('../src/lib/sync-client');
  await engine.configureSync(server, token);
  await engine.editLocalApplication({ kind: 'record', job: { ...job, company: 'c'.repeat(201) }, status: 'saved' });
  await engine.kickSync();

  now += 60_000;
  // One pull answers, so the change is refused; the pull after it fails.
  fetchServer.mockReset();
  fetchServer.mockResolvedValueOnce(Response.json({ changes: [], cursor: 1, more: false }));
  fetchServer.mockRejectedValue(new Error('offline'));
  await engine.kickSync();
  expect(storage.get('syncState')).toMatchObject({ queue: [], rejected: [{ name: 'c'.repeat(80) }] });

  now += 120_000;
  fetchServer.mockImplementation(online(undefined));
  await engine.kickSync();
  expect((await engine.getSyncStatus()).error).toContain('skipped');
});

it('clears the notice when the owner deletes the refused job', async () => {
  const engine = await import('../src/lib/sync-client');
  fetchServer.mockImplementation(online(undefined));
  await engine.configureSync(server, token);
  const saved = await engine.editLocalApplication({ kind: 'record', job: { ...job, company: 'c'.repeat(201) }, status: 'saved' });
  if (!saved) throw new Error('Expected the job to be saved');
  await engine.kickSync();
  expect((await engine.getSyncStatus()).error).toContain('skipped');

  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({ changes: [], cursor: 3, more: false });
    return Response.json({ kind: 'delete', id: JSON.parse(String(init.body)).id });
  });
  await engine.editLocalApplication({ kind: 'delete', id: saved.id });
  await engine.kickSync();
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0, error: undefined });
});

it('sends a queue stored by today’s install unchanged through the production loader and sender', async () => {
  // Frozen: never edit this file. A new protocol field must be optional, or ship with a migration of stored queues.
  const queued: SyncMutation[] = JSON.parse(readFileSync('tests/fixtures/sync-mutations.json', 'utf8'));
  expect(queued.map((mutation) => mutation.kind)).toEqual(['upsert', 'upsert', 'status', 'delete']);
  storage.set('syncState', { url: server, token, generation: 'stored', cursor: 0, queue: structuredClone(queued) });
  fetchServer.mockImplementation(async (_url: URL, init: RequestInit) => {
    if (init.method !== 'POST') return Response.json({ changes: [], cursor: 1, more: false });
    const sent: SyncMutation = JSON.parse(String(init.body));
    if (sent.kind === 'upsert') return Response.json(sent);
    if (sent.kind === 'delete') return Response.json({ kind: 'delete', id: sent.id });
    const [first] = queued;
    if (first?.kind !== 'upsert') throw new Error('The fixture starts with an upsert');
    return Response.json({ kind: 'upsert', job: { ...first.job, status: sent.status } });
  });
  const engine = await import('../src/lib/sync-client');

  await engine.kickSync();

  expect(posts()).toEqual(queued);
  expect(await engine.getSyncStatus()).toMatchObject({ pending: 0, error: undefined });
});
