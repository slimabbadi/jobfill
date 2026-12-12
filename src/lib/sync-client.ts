import { browser } from 'wxt/browser';
import { z } from 'zod/mini';
import { syncApplication, syncChange, syncPull } from './sync-protocol';
import type { SyncChange, SyncMutation } from './sync-protocol';
import {
  editAnswers, editApplications, getAnswers, getApplications, getSettings, getVariantLinks, getVariants,
  mergeProfile, saveAnswers, saveSettings, variantFileKey,
} from './store';
import type { AnswerEdit, ApplicationEdit, Backup, RestoreCounts } from './store';
import type { Application, Resume, ResumeVariant, Settings, VariantLink } from './types';
import { DOWN, jobId, readState, serverOrigin, UNREACHABLE } from './sync-status';
import type { SyncState } from './sync-status';
import {
  applyLinkCorrection, dataUrlBytes, linkFor, MAX_CORRECTIONS, MAX_VARIANT_BYTES, MAX_VARIANT_DATA_URL,
  variantCapProblem,
} from './variants';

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

/**
 * The variant link a write has to change, if any, built from the operation itself: a record that creates the
 * application or moves its status forward links it (the owner's choice, else the last choice), and a
 * deletion drops the link with the job. Recording a job you already sent never claims a résumé for it.
 * Returns undefined when no link key has to be written.
 */
async function variantLinksFor(
  edit: ApplicationEdit,
  job: Application | undefined,
  recorded: boolean,
): Promise<Record<string, VariantLink> | undefined> {
  if (edit.kind === 'record' && job && recorded) {
    const links = await getVariantLinks();
    const existing = links[job.id];
    if (existing?.source === 'chosen') return undefined;
    // `linkFor` hands back the same object when the link should stay, so identity says whether to write.
    const link = linkFor(await getVariants(), links, job.id, edit.variantId);
    return link && link !== existing ? { ...links, [job.id]: link } : undefined;
  }
  if (edit.kind === 'delete') {
    const links = await getVariantLinks();
    if (!links[edit.id]) return undefined;
    const rest = { ...links };
    delete rest[edit.id];
    return rest;
  }
  return undefined;
}

export async function editLocalApplication(edit: ApplicationEdit): Promise<Application | undefined> {
  const job = await write(async () => {
    const { apps, job, change, recorded = false } = editApplications(await getApplications(), edit);
    if (!change) return job;
    // The link is written in the same set as the job it describes, so the board and the attribution can
    // never disagree: a failed job write takes the link with it.
    const variantLinks = await variantLinksFor(edit, job, recorded);
    const state = await readState();
    if (state) state.queue.push(change);
    await browser.storage.local.set({
      applications: apps,
      ...(variantLinks ? { variantLinks } : {}),
      ...(state ? { syncState: state } : {}),
    });
    return job;
  });
  kickSync();
  return job;
}

/**
 * The owner corrected which variant a past application used. Only the link changes: the job's `history`
 * and `updatedAt` stay as they are, because a variant choice is not a status change. Writes nothing when
 * the application or the variant isn't there, so a stale dashboard can't leave a link dangling.
 */
export async function correctVariantLink(applicationId: string, variantId: string): Promise<VariantLink | undefined> {
  return write(async () => {
    const apps = await getApplications();
    if (!apps.some((app) => app.id === applicationId)) return undefined;
    const variants = await getVariants();
    if (!variants.some((variant) => variant.id === variantId)) return undefined;
    const links = await getVariantLinks();
    const current = links[applicationId];
    if (current?.variantId === variantId) return current;
    const link = applyLinkCorrection(current, variantId);
    await browser.storage.local.set({ variantLinks: { ...links, [applicationId]: link } });
    return link;
  });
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

/** A restored timestamp: the same bounds the sync protocol uses. */
const restoredTime = z.int().check(z.minimum(0), z.maximum(8_640_000_000_000_000));

/** A variant's bytes as a backup nests them. Base64 turns an 8 MB file into at most `MAX_VARIANT_DATA_URL`. */
const restoredFile = z.object({
  name: z.string().check(z.maxLength(300)),
  type: z.string().check(z.maxLength(200)),
  size: z.int().check(z.nonnegative(), z.maximum(MAX_VARIANT_BYTES)),
  dataUrl: z.string().check(z.startsWith('data:'), z.maxLength(MAX_VARIANT_DATA_URL)),
});

const restoredVariant = z.object({
  id: z.uuid(),
  name: z.string().check(z.minLength(1), z.maxLength(60)),
  note: z.optional(z.string().check(z.maxLength(500))),
  fileName: z.string().check(z.maxLength(300)),
  type: z.string().check(z.maxLength(200)),
  size: z.int().check(z.nonnegative(), z.maximum(MAX_VARIANT_BYTES)),
  createdAt: restoredTime,
  updatedAt: restoredTime,
  deletedAt: z.optional(z.nullable(restoredTime)),
  file: z.optional(restoredFile),
});

const restoredLinks = z.record(z.string().check(z.minLength(1), z.maxLength(200)), z.object({
  variantId: z.string().check(z.minLength(1), z.maxLength(200)),
  at: restoredTime,
  source: z.enum(['chosen', 'default']),
  corrections: z.array(z.object({
    from: z.optional(z.string().check(z.maxLength(200))),
    to: z.string().check(z.maxLength(200)),
    at: restoredTime,
  })).check(z.maxLength(MAX_CORRECTIONS)),
}));

type RestoreReply = { ok: true; counts: RestoreCounts } | { ok: false; error: string };

/** Validated here rather than in the dashboard, so the pages don't load zod. */
export async function restoreLocalBackup(backup: Backup): Promise<RestoreReply> {
  const jobs = z.array(syncApplication).safeParse(backup.applications ?? []);
  if (!jobs.success) return { ok: false, error: 'The backup’s application list is damaged, so nothing was changed.' };
  const variants = z.array(restoredVariant).safeParse(backup.variants ?? []);
  if (!variants.success) return { ok: false, error: 'The backup’s résumé variants are damaged, so nothing was changed.' };
  const links = restoredLinks.safeParse(backup.variantLinks ?? {});
  if (!links.success) return { ok: false, error: 'The backup’s résumé links are damaged, so nothing was changed.' };

  const restored: ResumeVariant[] = [];
  const files: Record<string, Resume> = {};
  const seen = new Set<string>();
  for (const { deletedAt, file, ...metadata } of variants.data) {
    if (seen.has(metadata.id)) {
      return { ok: false, error: 'The backup lists the same résumé variant twice, so nothing was changed.' };
    }
    seen.add(metadata.id);
    const tombstone = deletedAt != null;
    if (tombstone) {
      // A tombstone's bytes are gone by definition; a file beside it would be bytes nothing can use.
      restored.push({ ...metadata, deletedAt });
      continue;
    }
    // A live variant without its bytes would restore a name that can never fill a form.
    if (!file) {
      return { ok: false, error: `The backup is missing the file for “${metadata.name}”, so nothing was changed.` };
    }
    // Measure the bytes instead of trusting the declared sizes: a hand-edited file can claim one byte and
    // carry a megabyte, which would slip past a cap that counts what the backup says.
    const bytes = dataUrlBytes(file.dataUrl);
    if (bytes === undefined || bytes !== file.size || bytes !== metadata.size) {
      return {
        ok: false,
        error: `The backup’s file for “${metadata.name}” doesn’t match its recorded size, so nothing was changed.`,
      };
    }
    restored.push({ ...metadata, size: bytes });
    files[metadata.id] = file;
  }
  const over = variantCapProblem(restored);
  if (over) return { ok: false, error: `That backup is over the limit: ${over} Nothing was changed.` };

  await write(async () => {
    const { lastBackupAt, ...kept } = await getSettings();
    // The backup's settings win, but when this browser last saved a backup stays this browser's.
    const settings: Settings = { ...kept, ...fields(backup.settings), lastBackupAt };
    const data = {
      profile: backup.profile,
      resume: backup.resume,
      coverLetter: backup.coverLetter,
      variants: restored,
      variantLinks: links.data,
      answers: backup.answers,
      applications: jobs.data,
      settings,
    };
    const items: Record<string, unknown> = { ...data };
    for (const [id, file] of Object.entries(files)) items[variantFileKey(id)] = file;
    // Files of variants this backup doesn't carry would sit in storage unread. The old metadata names them,
    // so no scan of the whole store is needed.
    const stale = (await getVariants())
      .filter((variant) => !(variant.id in files))
      .map((variant) => variantFileKey(variant.id));
    const state = await readState();
    if (!state) {
      // Jobs, variants, their files and their links land in one write, so a stuck restore writes nothing.
      await browser.storage.local.set(items);
    } else {
      const applications = new Map((await getApplications()).map((app) => [app.id, app]));
      const mergedLinks = { ...(await getVariantLinks()) };
      for (const job of data.applications) {
        const current = applications.get(job.id);
        if (!current || job.updatedAt > current.updatedAt) {
          applications.set(job.id, job);
          // A job taken from the backup takes the backup's link; a local job that survived keeps its own,
          // including a variant chosen after the backup was made.
          const restoredLink = links.data[job.id];
          if (restoredLink) mergedLinks[job.id] = restoredLink;
          else delete mergedLinks[job.id];
        }
        state.queue.push({ kind: 'upsert', job });
      }
      await browser.storage.local.set({
        ...items,
        applications: [...applications.values()],
        variantLinks: mergedLinks,
        syncState: state,
      });
    }
    if (stale.length) {
      try {
        await browser.storage.local.remove(stale);
      } catch (error) {
        // The restore itself is done and correct; leftover bytes only cost storage.
        console.error('Jobfill couldn’t remove résumé variant files the restore replaced.', error);
      }
    }
  });
  kickSync();
  return {
    ok: true,
    counts: {
      applications: jobs.data.length,
      answers: Array.isArray(backup.answers) ? backup.answers.length : 0,
      variants: restored.length,
      links: Object.keys(links.data).length,
    },
  };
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
  if (PROXY_DOWN.has(response.status)) throw new Error(DOWN);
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
    // The server's id becomes the job's id; the variant link follows it in the same write, or the
    // attribution is lost the first time this installation syncs. A deleted job keeps no link at all.
    let variantLinks: Record<string, VariantLink> | undefined;
    if (from !== to || change.kind === 'delete') {
      const links = await getVariantLinks();
      const next = { ...links };
      let touched = false;
      if (from !== to && next[from]) {
        // A link already stored under the server's id describes that job; it is not overwritten.
        next[to] ??= next[from];
        delete next[from];
        touched = true;
      }
      if (change.kind === 'delete' && next[to]) {
        delete next[to];
        touched = true;
      }
      if (touched) variantLinks = next;
    }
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
    await browser.storage.local.set({
      applications: [...apps.values()],
      ...(variantLinks ? { variantLinks } : {}),
      syncState: state,
    });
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
        let variantLinks: Record<string, VariantLink> | undefined;
        if (applicable.length) {
          const apps = new Map((await getApplications()).map((job) => [job.id, job]));
          for (const change of applicable) applyChange(apps, change);
          applications = [...apps.values()];
          // A job deleted on the server takes its variant link with it: no job, no attribution.
          const gone = applicable.flatMap((change) => change.kind === 'delete' ? [change.id] : []);
          if (gone.length) {
            const links = await getVariantLinks();
            const dropped = gone.filter((id) => links[id]);
            if (dropped.length) {
              variantLinks = { ...links };
              for (const id of dropped) delete variantLinks[id];
            }
          }
        }
        // Follow-up runs have an empty queue, so they'd wipe the notice before anyone sees it. It lasts until a
        // real error replaces it or sync is set up again.
        const error = skipped ?? (current.error === SKIPPED ? SKIPPED : undefined);
        Object.assign(current, { cursor, epoch: epoch ?? current.epoch, failures: undefined, retryAt: undefined, error });
        if (!more) current.lastSync = Date.now();
        await browser.storage.local.set({
          syncState: current,
          ...(applications ? { applications } : {}),
          ...(variantLinks ? { variantLinks } : {}),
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
