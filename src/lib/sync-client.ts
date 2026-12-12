import { browser } from 'wxt/browser';
import { z } from 'zod/mini';
import { syncApplication, syncChange, syncPull } from './sync-protocol';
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

/** After this many failed manual runs in a row, Sync now reports the limit. Automatic sync never stops. */
export const SYNC_RETRY_LIMIT = 5;
export const retryLimitMessage = (failures: number) =>
  `Sync has failed ${failures} times in a row. Check your server; automatic sync keeps retrying in the background.`;

/** What one run of the sync loop did, for the dashboard's Sync now. */
export type SyncOutcome = 'synced' | 'waiting' | 'failed' | 'disabled';

export interface SyncRun {
  outcome: SyncOutcome;
  /** The real cause when the run failed. */
  error?: string;
  /** The next automatic attempt, while the backoff waits. */
  retryAt?: number;
  /** Consecutive failures after a failed run. */
  failures?: number;
}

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

/** The server refused a change as invalid; sending it again can never succeed. */
class Refused extends Error {}
export const SKIPPED_NOTICE = 'The server refused one change, so it was skipped. Edit that job again to resend it.';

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
  if (PROXY_DOWN.has(response.status)) throw new Error(DOWN);
  if (response.status === 401) throw new Error('The server rejected this token. Create a new device token and update sync.');
  // Only for pushes: a 404 on a pull or connection test means a wrong address, not a bad change.
  if (mutation && [400, 404, 413, 422].includes(response.status)) throw new Refused(SKIPPED_NOTICE);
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

async function syncOnce(): Promise<SyncRun> {
  let state = await readState();
  if (!state?.token) return { outcome: 'disabled' };
  const config = { url: state.url, token: state.token };
  const { generation } = state;
  if (state.retryAt && state.retryAt > Date.now()) {
    await browser.alarms.create(SYNC_RETRY, { when: state.retryAt });
    return { outcome: 'waiting', retryAt: state.retryAt, failures: state.failures ?? 0 };
  }

  let skipped: string | undefined;
  try {
    // A restore can remove jobs that pending mutations refer to. Replay local jobs first.
    if (state.epoch && state.queue.length) {
      const { epoch } = await pullPage(config, state.cursor);
      if (await resetForChangedEpoch(state, epoch)) return { outcome: 'synced' };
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
        if (!(await dropRefused(generation, sent))) return { outcome: 'synced' };
        state = await readState();
        continue;
      }
      const change = syncChange.safeParse(reply);
      if (!change.success) throw new Error('The server returned an invalid job. Check that it is running the latest Jobfill version.');
      if (!(await acceptPush(generation, sent, change.data))) return { outcome: 'synced' };
      state = await readState();
    }

    while (state?.generation === generation) {
      const { more, changes, cursor, epoch } = await pullPage(config, state.cursor);
      if (await resetForChangedEpoch(state, epoch)) return { outcome: 'synced' };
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
        const error = skipped ?? (current.error === SKIPPED_NOTICE ? SKIPPED_NOTICE : undefined);
        Object.assign(current, { cursor, epoch: epoch ?? current.epoch, failures: undefined, retryAt: undefined, error });
        if (!more) current.lastSync = Date.now();
        await browser.storage.local.set({
          syncState: current,
          ...(applications ? { applications } : {}),
        });
        return current;
      });
      if (!more) return { outcome: 'synced' };
    }
    return { outcome: 'synced' };
  } catch (error) {
    const run = await write(async () => {
      const current = await readState();
      if (current?.generation !== generation) return undefined;
      const failures = (current.failures ?? 0) + 1;
      const retryAt = Date.now() + Math.min(30 * 60_000, 30_000 * 2 ** (failures - 1));
      const message = error instanceof Error ? error.message : 'Sync failed. Jobfill will try again.';
      await browser.storage.local.set({ syncState: { ...current, failures, retryAt, error: message } });
      await browser.alarms.create(SYNC_RETRY, { when: retryAt });
      return { outcome: 'failed' as const, error: message, retryAt, failures };
    });
    return run ?? { outcome: 'synced' };
  }
}

let starting = false;

export interface SyncNowResult {
  ok: boolean;
  /** Another run was in flight, so this one did nothing. */
  busy?: boolean;
  /** Sync is off, so there is nothing to run. */
  disabled?: boolean;
  /** The backoff is still counting down; retryAt is when the next automatic attempt runs. */
  waiting?: boolean;
  retryAt?: number;
  /** Why the run didn't finish cleanly. */
  error?: string;
}

function syncNowResult(run: SyncRun): SyncNowResult {
  switch (run.outcome) {
    case 'synced':
      // A kept skipped-change notice is not a failed run; the outcome decides, not the stored error.
      return { ok: true };
    case 'waiting':
      return {
        ok: false,
        waiting: true,
        ...(run.retryAt ? { retryAt: run.retryAt } : {}),
        // The backoff still carries the count, so reaching the limit is reported even between attempts.
        ...((run.failures ?? 0) >= SYNC_RETRY_LIMIT ? { error: retryLimitMessage(run.failures!) } : {}),
      };
    case 'disabled':
      return { ok: false, disabled: true };
    case 'failed':
      return {
        ok: false,
        error: (run.failures ?? 0) >= SYNC_RETRY_LIMIT ? retryLimitMessage(run.failures!) : run.error ?? 'Sync failed. Jobfill will try again.',
        ...(run.retryAt ? { retryAt: run.retryAt } : {}),
      };
  }
}

/**
 * The dashboard's Sync now. It goes through the same backoff state as automatic runs and refuses
 * to start while another run is in flight. The retry limit is reported here only; automatic sync
 * keeps retrying forever.
 */
export async function syncNow(): Promise<SyncNowResult> {
  if (running || starting) return { ok: false, busy: true };
  starting = true;
  try {
    const state = await readState();
    if (!state?.token) return { ok: false, disabled: true };
    const run = await kickSync();
    return syncNowResult(run ?? { outcome: 'failed', error: 'Sync didn’t start. Try again.' });
  } finally {
    starting = false;
  }
}

let requested = false;
let running: Promise<SyncRun | undefined> | undefined;
const SEVERITY: Record<SyncOutcome, number> = { disabled: 0, synced: 1, waiting: 2, failed: 3 };

export function kickSync(): Promise<SyncRun | undefined> {
  requested = true;
  if (!running) {
    running = Promise.resolve().then(async () => {
      // Keep the most severe run across follow-up iterations: a failed run stays failed even if a
      // local edit triggers a second iteration that only waits out the new backoff.
      let worst: SyncRun | undefined;
      while (requested) {
        requested = false;
        const run = await syncOnce();
        if (!worst || SEVERITY[run.outcome] > SEVERITY[worst.outcome]) worst = run;
      }
      return worst;
    }).finally(() => { running = undefined; });
  }
  return running;
}
