import { browser } from 'wxt/browser';
import { syncChange, syncPull } from './sync-protocol';
import type { SyncChange, SyncMutation } from './sync-protocol';
import { editApplications, getApplications } from './store';
import type { ApplicationEdit, Shape } from './store';
import type { Application } from './types';

export const SYNC_ALARM = 'job-sync';
export const SYNC_RETRY = 'job-sync-retry';

interface Credentials {
  url: string;
  token: string;
}

interface SyncState {
  url: string;
  token?: string;
  generation: string;
  cursor: number;
  epoch?: string;
  queue: SyncMutation[];
  lastSync?: number;
  error?: string;
  failures?: number;
  retryAt?: number;
}

export interface SyncStatus {
  url: string;
  enabled: boolean;
  pending: number;
  /** Jobs with a change still waiting to be sent. Their local id may not be the server's yet. */
  pendingIds: string[];
  lastSync?: number;
  error?: string;
}

async function readState(): Promise<SyncState | undefined> {
  return (await browser.storage.local.get('syncState')).syncState as SyncState | undefined;
}

export async function getSyncStatus(): Promise<SyncStatus> {
  const state = await readState();
  return {
    url: state?.url ?? '',
    enabled: !!state?.token,
    pending: state?.queue.length ?? 0,
    pendingIds: [...new Set(state?.queue.map(jobId))],
    lastSync: state?.lastSync,
    error: state?.error,
  };
}

// A single background instance writes jobs and the queue together. Network waits stay outside this lock.
let writes = Promise.resolve();
function write<T>(fn: () => Promise<T>): Promise<T> {
  const result = writes.then(fn);
  writes = result.then(() => undefined, () => undefined);
  return result;
}

export async function editLocalApplication(edit: ApplicationEdit): Promise<Application | undefined> {
  const job = await write(async () => {
    const { apps, job, change } = editApplications(await getApplications(), edit);
    if (!change) return job;
    const state = await readState();
    if (state) state.queue.push(change);
    await browser.storage.local.set({ applications: apps, ...(state ? { syncState: state } : {}) });
    return job;
  });
  kickSync();
  return job;
}

export async function restoreLocalBackup(data: Shape): Promise<void> {
  await write(async () => {
    const state = await readState();
    if (!state) {
      await browser.storage.local.set(data);
      return;
    }
    const applications = new Map((await getApplications()).map((app) => [app.id, app]));
    for (const job of data.applications) {
      const current = applications.get(job.id);
      if (!current || job.updatedAt > current.updatedAt) applications.set(job.id, job);
      state.queue.push({ kind: 'upsert', job });
    }
    await browser.storage.local.set({ ...data, applications: [...applications.values()], syncState: state });
  });
  kickSync();
}

/** The server's origin when `raw` is an HTTPS (or localhost) address with no path, credentials, query or hash. */
function serverOrigin(raw: string): string | undefined {
  const url = URL.parse(raw.trim());
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined;
  return url.origin;
}

function credentials(rawUrl: string, rawToken: string): Credentials {
  const url = serverOrigin(rawUrl);
  if (!url) throw new Error('Enter the server’s HTTPS address, without a path.');
  const token = rawToken.trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Copy a device token from the server’s Browser extension settings.');
  return { url, token };
}

/**
 * A page of the web app, built only from the stored server address. Undefined when sync is off or the stored
 * address fails the same check that setup applies.
 */
export function serverLink(status: Pick<SyncStatus, 'url' | 'enabled'>, path: '/' | '/board' | `/jobs/${string}`): string | undefined {
  const origin = status.enabled ? serverOrigin(status.url) : undefined;
  return origin && new URL(path, origin).href;
}

/**
 * The job's page on the server, or undefined while its id may still be a local one. A job with a change waiting
 * to send can still carry a local id; the server swaps in its own when it accepts the change.
 */
export function serverJobLink(status: SyncStatus, id: string): string | undefined {
  return status.pendingIds.includes(id) ? undefined : serverLink(status, `/jobs/${encodeURIComponent(id)}`);
}

const UNREACHABLE = 'Couldn’t reach the server. Check the address and your connection.';
export const isUnreachable = (status: Pick<SyncStatus, 'enabled' | 'error'>) => status.enabled && status.error === UNREACHABLE;

/** The server refused a change as invalid; sending it again can never succeed. */
class Refused extends Error {}
const SKIPPED = 'The server refused one change, so it was skipped. Edit that job again to resend it.';

async function request(config: Credentials, cursor: number, mutation?: SyncMutation): Promise<unknown> {
  const url = new URL('/api/sync', config.url);
  if (!mutation) url.searchParams.set('cursor', String(cursor));
  let response: Response;
  try {
    response = await fetch(url, {
      method: mutation ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${config.token}`, ...(mutation ? { 'Content-Type': 'application/json' } : {}) },
      body: mutation && JSON.stringify(mutation),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (response.status === 401) throw new Error('The server rejected this token. Create a new device token and update sync.');
  // Only for pushes: a 404 on a pull or connection test means a wrong address, not a bad change.
  if (mutation && [400, 404, 413, 422].includes(response.status)) throw new Refused(SKIPPED);
  if (!response.ok) throw new Error('The server couldn’t sync your jobs. Check that it is running the latest Jobfill version.');
  return response.json().catch(() => undefined);
}

export async function testConnection(url: string, token: string): Promise<void> {
  const current = await readState();
  const config = credentials(url, token || (URL.parse(url.trim())?.origin === current?.url ? current?.token ?? '' : ''));
  if (!syncPull.safeParse(await request(config, 0)).success) {
    throw new Error('This address didn’t return a Jobfill job list. Check the server address.');
  }
}

async function localUpserts(): Promise<SyncMutation[]> {
  return (await getApplications()).map((job) => ({ kind: 'upsert', job }));
}

export async function configureSync(url: string, token: string): Promise<void> {
  await write(async () => {
    const current = await readState();
    const config = credentials(url, token || (URL.parse(url.trim())?.origin === current?.url ? current?.token ?? '' : ''));
    const generation = crypto.randomUUID();
    let state: SyncState;
    if (current?.url === config.url && (current.token || current.epoch || current.cursor || current.queue.length)) {
      state = { ...current, ...config, generation, error: undefined, failures: undefined, retryAt: undefined };
    } else {
      state = { ...config, generation, cursor: 0, queue: await localUpserts() };
    }
    await browser.storage.local.set({ syncState: state });
  });
  kickSync();
}

export async function pauseSync(): Promise<void> {
  await write(async () => {
    const state = await readState();
    if (!state) return;
    await browser.storage.local.set({
      syncState: { ...state, token: undefined, generation: crypto.randomUUID(), error: undefined, failures: undefined, retryAt: undefined },
    });
  });
}

const jobId = (change: SyncMutation | SyncChange) => change.kind === 'upsert' ? change.job.id : change.id;

function applyChange(apps: Map<string, Application>, change: SyncChange) {
  if (change.kind === 'upsert') apps.set(change.job.id, change.job);
  else apps.delete(change.id);
}

async function dropRefused(generation: string, sent: SyncMutation) {
  return write(async () => {
    const state = await readState();
    if (state?.generation !== generation || JSON.stringify(state.queue[0]) !== JSON.stringify(sent)) return false;
    state.queue.shift();
    await browser.storage.local.set({ syncState: state });
    return true;
  });
}

async function acceptPush(generation: string, sent: SyncMutation, change: SyncChange) {
  return write(async () => {
    const state = await readState();
    if (state?.generation !== generation) return false;
    const from = jobId(sent);
    const to = jobId(change);
    state.queue.shift();
    const apps = new Map((await getApplications()).map((job) => [job.id, job]));
    if (from !== to) {
      const pending = state.queue.some((item) => jobId(item) === from);
      if (pending) {
        const job = apps.get(from);
        if (job && job.updatedAt >= (apps.get(to)?.updatedAt ?? 0)) apps.set(to, { ...job, id: to });
        state.queue = state.queue.map((item) => {
          if (jobId(item) !== from) return item;
          return item.kind === 'upsert' ? { ...item, job: { ...item.job, id: to } } : { ...item, id: to };
        });
      }
      apps.delete(from);
    }
    if (!state.queue.some((item) => jobId(item) === to)) applyChange(apps, change);
    await browser.storage.local.set({ applications: [...apps.values()], syncState: state });
    return true;
  });
}

async function pullPage(config: Credentials, cursor: number) {
  const page = syncPull.safeParse(await request(config, cursor));
  if (!page.success) throw new Error('The server returned an invalid job list. Check that it is running the latest Jobfill version.');
  return page.data;
}

async function resetForChangedEpoch(state: SyncState, epoch: string | undefined) {
  if (!epoch || !state.epoch || epoch === state.epoch) return false;
  await write(async () => {
    const current = await readState();
    if (current?.generation !== state.generation) return;
    const queue = [...await localUpserts(), ...current.queue];
    await browser.storage.local.set({ syncState: { ...current, epoch, cursor: 0, queue } });
    requested = true;
  });
  return true;
}

async function syncOnce() {
  let state = await readState();
  if (!state?.token) return;
  const config = { url: state.url, token: state.token };
  const { generation } = state;
  if (state.retryAt && state.retryAt > Date.now()) {
    await browser.alarms.create(SYNC_RETRY, { when: state.retryAt });
    return;
  }

  let skipped: string | undefined;
  try {
    // A restore can remove jobs that pending mutations refer to. Replay local jobs first.
    if (state.epoch && state.queue.length) {
      const { epoch } = await pullPage(config, state.cursor);
      if (await resetForChangedEpoch(state, epoch)) return;
    }

    while (state?.generation === generation) {
      const sent = state.queue[0];
      if (!sent) break;
      let reply: unknown;
      try {
        reply = await request(config, 0, sent);
      } catch (error) {
        // A refused change would block everything queued after it, so drop it and carry on.
        if (!(error instanceof Refused)) throw error;
        skipped = error.message;
        if (!(await dropRefused(generation, sent))) return;
        state = await readState();
        continue;
      }
      const change = syncChange.safeParse(reply);
      if (!change.success) throw new Error('The server returned an invalid job. Check that it is running the latest Jobfill version.');
      if (!(await acceptPush(generation, sent, change.data))) return;
      state = await readState();
    }

    while (state?.generation === generation) {
      const { more, changes, cursor, epoch } = await pullPage(config, state.cursor);
      if (await resetForChangedEpoch(state, epoch)) return;
      if (more && cursor <= state.cursor) throw new Error('The server couldn’t advance sync. Check its version.');
      state = await write(async () => {
        const current = await readState();
        if (current?.generation !== generation) return undefined;
        const pending = new Set(current.queue.map(jobId));
        const applicable = changes.filter((change) => !pending.has(jobId(change)));
        let applications: Application[] | undefined;
        if (applicable.length) {
          const apps = new Map((await getApplications()).map((job) => [job.id, job]));
          for (const change of applicable) applyChange(apps, change);
          applications = [...apps.values()];
        }
        // Follow-up runs have an empty queue, so they'd wipe the notice before anyone sees it. It lasts until a
        // real error replaces it or sync is set up again.
        const error = skipped ?? (current.error === SKIPPED ? SKIPPED : undefined);
        Object.assign(current, { cursor, epoch: epoch ?? current.epoch, failures: undefined, retryAt: undefined, error });
        if (!more) current.lastSync = Date.now();
        await browser.storage.local.set({
          syncState: current,
          ...(applications ? { applications } : {}),
        });
        return current;
      });
      if (!more) return;
    }
  } catch (error) {
    await write(async () => {
      const current = await readState();
      if (current?.generation !== generation) return;
      const failures = (current.failures ?? 0) + 1;
      const retryAt = Date.now() + Math.min(30 * 60_000, 30_000 * 2 ** (failures - 1));
      const message = error instanceof Error ? error.message : 'Sync failed. Jobfill will try again.';
      await browser.storage.local.set({ syncState: { ...current, failures, retryAt, error: message } });
      await browser.alarms.create(SYNC_RETRY, { when: retryAt });
    });
  }
}

let requested = false;
let running: Promise<void> | undefined;
export function kickSync(): Promise<void> {
  requested = true;
  if (!running) {
    running = Promise.resolve().then(async () => {
      while (requested) {
        requested = false;
        await syncOnce();
      }
    }).finally(() => { running = undefined; });
  }
  return running;
}
