import { browser } from 'wxt/browser';
import { z } from 'zod/mini';
import { syncApplication, syncChange, syncMutation, syncPull } from './sync-protocol';
import type { SyncChange, SyncMutation } from './sync-protocol';
import { editAnswers, editApplications, getAnswers, getApplications, getSettings, mergeProfile, saveAnswers, saveSettings } from './store';
import type { AnswerEdit, ApplicationEdit, Backup, Shape } from './store';
import type { Application, Settings } from './types';
import { DOWN, jobId, readState, serverOrigin, UNREACHABLE } from './sync-status';
import type { SyncState } from './sync-status';

export { getSyncStatus, isUnreachable, serverJobLink, serverLink } from './sync-status';
export type { SyncStatus } from './sync-status';

export const SYNC_ALARM = 'job-sync';
export const SYNC_RETRY = 'job-sync-retry';

interface Credentials {
  url: string;
  token: string;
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

/** Profile saves from the dashboard and the side panel share this queue with restores, so neither drops a field. */
export const updateLocalProfile = (fields: unknown) => write(() => mergeProfile(fields));

/** Answer edits from the side panel, submitted forms and the dashboard change one answer each, in the same queue. */
export const editLocalAnswer = (edit: AnswerEdit) => write(async () => {
  const { answers, changed } = editAnswers(await getAnswers(), edit);
  if (changed) await saveAnswers(answers);
  return changed;
});

const fields = (value: unknown): object =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** A switch saved on the Settings page and a finished backup change different settings, so both are kept. */
export const updateLocalSettings = (patch: Partial<Settings>) =>
  write(async () => saveSettings({ ...(await getSettings()), ...fields(patch) }));

/** Validated here rather than in the dashboard, so the pages don't load zod. */
export async function restoreLocalBackup(backup: Backup): Promise<{ ok: boolean; error?: string }> {
  const jobs = z.array(syncApplication).safeParse(backup.applications ?? []);
  if (!jobs.success) return { ok: false, error: 'The backup’s application list is damaged, so nothing was changed.' };
  await write(async () => {
    const { lastBackupAt, ...kept } = await getSettings();
    // The backup's settings win, but when this browser last saved a backup stays this browser's.
    const settings: Settings = { ...kept, ...fields(backup.settings), lastBackupAt };
    const data: Shape = { ...backup, applications: jobs.data, settings };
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
  return { ok: true };
}

function credentials(rawUrl: string, rawToken: string): Credentials {
  const url = serverOrigin(rawUrl);
  if (!url) throw new Error('Enter the server’s HTTPS address, without a path.');
  const token = rawToken.trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Copy a device token from the server’s Browser extension settings.');
  return { url, token };
}

// Cloudflare Tunnel and other proxies answer these while the server behind them is down or restarting.
const PROXY_DOWN = new Set([502, 503, 504, 520, 521, 522, 523, 524, 530]);

/** A change the server or this client refused as invalid; sending it again can never succeed. */
class Refused extends Error {}

async function request(config: Credentials, cursor: number, mutation?: SyncMutation): Promise<unknown> {
  const url = new URL('/api/sync', config.url);
  if (!mutation) url.searchParams.set('cursor', String(cursor));
  // Only protocol keys leave the browser: parsing drops anything else a stored job or an edit carries.
  const body = mutation && syncMutation.safeParse(mutation);
  if (body && !body.success) {
    // The server would refuse it, but only a server that answers can: while it is away or rejects the token,
    // this pull throws first and the change stays queued.
    await pullPage(config, cursor);
    throw new Refused();
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method: mutation ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${config.token}`, ...(mutation ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body.data),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (PROXY_DOWN.has(response.status)) throw new Error(DOWN);
  if (response.status === 401) throw new Error('The server rejected this token. Create a new device token and update sync.');
  // Only for pushes: a 404 on a pull or connection test means a wrong address, not a bad change.
  if (mutation && [400, 404, 413, 422].includes(response.status)) throw new Refused();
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

function applyChange(apps: Map<string, Application>, change: SyncChange) {
  if (change.kind === 'upsert') apps.set(change.job.id, change.job);
  else apps.delete(change.id);
}

async function dropRefused(generation: string, sent: SyncMutation) {
  return write(async () => {
    const state = await readState();
    if (state?.generation !== generation || JSON.stringify(state.queue[0]) !== JSON.stringify(sent)) return false;
    state.queue.shift();
    const id = jobId(sent);
    const rejected = (state.rejected ?? []).filter((item) => item.id !== id);
    // A refused delete leaves no local text to protect.
    if (sent.kind !== 'delete') {
      const job = sent.kind === 'upsert' ? sent.job : (await getApplications()).find((app) => app.id === id);
      const name = [job?.company, job?.title].filter(Boolean).join(' – ').slice(0, 80) || 'an untitled job';
      rejected.push({ id, name });
    }
    await browser.storage.local.set({ syncState: { ...state, rejected } });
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
    state.rejected = state.rejected?.filter((item) => item.id !== from);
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
    const held = state.rejected?.some((item) => item.id === to);
    if (!held && !state.queue.some((item) => jobId(item) === to)) applyChange(apps, change);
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
        reply = await request(config, state.cursor, sent);
      } catch (error) {
        // A refused change would block everything queued after it, so drop it and carry on.
        if (!(error instanceof Refused)) throw error;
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
        // Queued changes go out first, and a refused job keeps what the owner typed instead of the server's copy.
        const held = new Set([...current.queue.map(jobId), ...(current.rejected ?? []).map((item) => item.id)]);
        const applicable = changes.filter((change) => !held.has(jobId(change)));
        let applications: Application[] | undefined;
        if (applicable.length) {
          const apps = new Map((await getApplications()).map((job) => [job.id, job]));
          for (const change of applicable) applyChange(apps, change);
          applications = [...apps.values()];
        }
        Object.assign(current, { cursor, epoch: epoch ?? current.epoch, failures: undefined, retryAt: undefined, error: undefined });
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
