import { browser } from 'wxt/browser';
import type { SyncChange, SyncMutation } from './sync-protocol';

// Reading sync state needs no validators, so content scripts can link to the server without loading zod.

export interface SyncState {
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
  /** Jobs whose change was refused. This browser's copy is left alone until a later change to it is accepted. */
  rejected?: { id: string; name: string }[];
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

export async function readState(): Promise<SyncState | undefined> {
  return (await browser.storage.local.get('syncState')).syncState as SyncState | undefined;
}

/** Stays until each job's change gets through, so a failed pull or a restart can't hide it. */
function skippedNotice(rejected: SyncState['rejected']) {
  if (!rejected?.length) return undefined;
  const names = rejected.map((item) => item.name).join(', ');
  return rejected.length === 1
    ? `A change to ${names} couldn’t be sent, so it was skipped. Edit that job again to resend it.`
    : `Changes to ${rejected.length} jobs couldn’t be sent, so they were skipped: ${names}. Edit those jobs again to resend them.`;
}

export async function getSyncStatus(): Promise<SyncStatus> {
  const state = await readState();
  return {
    url: state?.url ?? '',
    enabled: !!state?.token,
    pending: state?.queue.length ?? 0,
    pendingIds: [...new Set(state?.queue.map(jobId))],
    lastSync: state?.lastSync,
    error: state?.error ?? skippedNotice(state?.rejected),
  };
}

export const UNREACHABLE = 'Couldn’t reach the server. Check the address and your connection.';
export const DOWN = 'Your server isn’t responding. Jobfill will try again.';
export const isUnreachable = (status: Pick<SyncStatus, 'enabled' | 'error'>) =>
  status.enabled && (status.error === UNREACHABLE || status.error === DOWN);

export const jobId = (change: SyncMutation | SyncChange) => change.kind === 'upsert' ? change.job.id : change.id;

/** The server's origin when `raw` is an HTTPS (or localhost) address with no path, credentials, query or hash. */
export function serverOrigin(raw: string): string | undefined {
  const url = URL.parse(raw.trim());
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined;
  return url.origin;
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
