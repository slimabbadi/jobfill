import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { Db } from './db';
import { gmailAccount, gmailMessages } from './db/schema';
import type { GmailClient } from './gmail-sync';
import { GmailProblem, HistoryGone } from './gmail-sync';

export const STATE_COOKIE = 'jobfill_gmail_state';
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SLOW_DOWN = new GmailProblem('Gmail asked to slow down. Checking again in 15 minutes.', 15 * 60 * 1000);
const SIGNED_OUT = new GmailProblem('Google no longer accepts this connection. Reconnect Gmail to keep reading replies.', 0, true);

function key(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is not set');
  return Buffer.from(hkdfSync('sha256', secret, '', 'jobfill gmail refresh token', 32));
}

/** Encrypts the refresh token, so a copy of the database alone can't read the mailbox. */
export function seal(text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function unseal(sealed: string): string {
  const [iv, tag, data] = sealed.split('.').map((part) => Buffer.from(part, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

const redirectUri = () => `${process.env.BETTER_AUTH_URL}/api/gmail/callback`;

export function consentUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: GMAIL_SCOPE,
    // Offline and consent, so Google returns a refresh token every time.
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  const owner = process.env.OWNER_EMAIL?.trim();
  if (owner) params.set('login_hint', owner);
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

async function token(body: Record<string, string>) {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID ?? '',
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '',
      ...body,
    }),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, string | number | undefined>;
  if (data.error === 'invalid_grant') throw SIGNED_OUT;
  if (!response.ok || typeof data.access_token !== 'string') throw new Error(`Google token request failed: ${response.status}`);
  return data;
}

/** Trades the code from Google's consent page for tokens, and checks only read access was given. */
export async function exchangeCode(code: string) {
  const data = await token({ code, grant_type: 'authorization_code', redirect_uri: redirectUri() });
  const scopes = String(data.scope ?? '').split(' ');
  if (!scopes.includes(GMAIL_SCOPE)) throw new Error('Read access to Gmail was not granted');
  if (typeof data.refresh_token !== 'string') throw new Error('Google returned no refresh token');
  return { refreshToken: data.refresh_token, accessToken: String(data.access_token) };
}

class NotFound extends Error {}

async function call(accessToken: string, path: string, body?: object): Promise<unknown> {
  const response = await fetch(`${API}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${accessToken}`, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (response.ok) {
    // stop answers with an empty body.
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  const reason = await response.text();
  if (response.status === 429 || (response.status === 403 && /rate|quota/i.test(reason))) throw SLOW_DOWN;
  if (response.status === 401) throw SIGNED_OUT;
  if (response.status === 404) throw new NotFound(path);
  throw new Error(`Gmail answered ${response.status}`);
}

export async function mailboxAddress(accessToken: string): Promise<string> {
  const profile = (await call(accessToken, 'profile')) as { emailAddress?: string };
  return profile.emailAddress ?? '';
}

export interface LiveGmailClient extends GmailClient {
  /** Asks Gmail to push inbox changes to a Pub/Sub topic. Lasts 7 days unless renewed. */
  watch(topicName: string): Promise<{ historyId: string; expiresAt: Date }>;
  /** Stops the pushes. */
  stop(): Promise<void>;
}

export function gmailClient(refreshToken: string): LiveGmailClient {
  let access: { value: string; until: number } | null = null;
  const accessToken = async () => {
    if (!access || access.until < Date.now()) {
      const data = await token({ refresh_token: refreshToken, grant_type: 'refresh_token' });
      // A minute early, so a token never expires mid-request.
      access = { value: String(data.access_token), until: Date.now() + (Number(data.expires_in) - 60) * 1000 };
    }
    return access.value;
  };
  return {
    async list(query, pageToken) {
      const params = new URLSearchParams({ q: query, maxResults: '500' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = (await call(await accessToken(), `messages?${params}`)) as {
        messages?: { id: string }[];
        nextPageToken?: string;
      };
      return { ids: (page.messages ?? []).map((m) => m.id), nextPageToken: page.nextPageToken };
    },
    async get(id) {
      return call(await accessToken(), `messages/${encodeURIComponent(id)}?format=full`).catch((error) => {
        if (error instanceof NotFound) return null;
        throw error;
      });
    },
    async historyId() {
      const profile = (await call(await accessToken(), 'profile')) as { historyId: string };
      return profile.historyId;
    },
    async history(startHistoryId, pageToken) {
      const params = new URLSearchParams({ startHistoryId, historyTypes: 'messageAdded', maxResults: '500' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = (await call(await accessToken(), `history?${params}`).catch((error) => {
        throw error instanceof NotFound ? new HistoryGone() : error;
      })) as {
        history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[];
        historyId: string;
        nextPageToken?: string;
      };
      const added = (page.history ?? []).flatMap((h) => h.messagesAdded ?? []);
      return {
        added: added.map(({ message }) => ({ id: message.id, labelIds: message.labelIds ?? [] })),
        historyId: page.historyId,
        nextPageToken: page.nextPageToken,
      };
    },
    async watch(topicName) {
      const answer = (await call(await accessToken(), 'watch', {
        topicName,
        labelIds: ['INBOX'],
        labelFilterBehavior: 'INCLUDE',
      })) as { historyId: string; expiration: string };
      return { historyId: answer.historyId, expiresAt: new Date(Number(answer.expiration)) };
    },
    async stop() {
      await call(await accessToken(), 'stop', {});
    },
  };
}

export async function saveAccount(db: Db, email: string, refreshToken: string): Promise<void> {
  const [existing] = await db.select().from(gmailAccount).limit(1);
  // Another mailbox starts over, so its cache isn't mixed with the old one.
  if (existing && existing.email !== email) await forgetAccount(db);
  // A fresh connection is trusted again; the first check after it decides the health line from there.
  const values = { email, refreshToken: seal(refreshToken), pausedUntil: null, problem: '', needsReauth: false };
  await db
    .insert(gmailAccount)
    .values({ id: 'me', ...values })
    .onConflictDoUpdate({ target: gmailAccount.id, set: values });
}

/** How long without a successful check before a connected mailbox is shown as stale. */
export const GMAIL_STALE_MS = 6 * 60 * 60 * 1000;

export type GmailHealthState = 'never' | 'stale' | 'reauth' | 'error' | 'ok';

export interface GmailHealth {
  state: GmailHealthState;
  /** The connected address, empty when Gmail was never connected. */
  email: string;
  /** When the last check actually finished reading Gmail, not when it last tried. */
  lastSuccessAt: Date | null;
  /** The last error, empty when the last run had none. */
  problem: string;
}

type HealthRow = Pick<typeof gmailAccount.$inferSelect, 'email' | 'lastSuccessAt' | 'needsReauth' | 'problem'>;

/**
 * What the owner needs to know about Gmail, from what the worker recorded. A mailbox is stale when
 * no check has succeeded for a while: new mail is not arriving, so saying "watching" would be
 * untrue. The live watch is not part of this — without it the hourly check still finds mail.
 */
export function gmailHealth(account: HealthRow | null, now = new Date()): GmailHealth {
  if (!account) return { state: 'never', email: '', lastSuccessAt: null, problem: '' };
  const { email, lastSuccessAt, needsReauth, problem } = account;
  if (needsReauth) return { state: 'reauth', email, lastSuccessAt, problem };
  if (problem) return { state: 'error', email, lastSuccessAt, problem };
  const fresh = !!lastSuccessAt && now.getTime() - lastSuccessAt.getTime() < GMAIL_STALE_MS;
  return { state: fresh ? 'ok' : 'stale', email, lastSuccessAt, problem };
}

export async function getAccount(db: Db) {
  const [account] = await db.select().from(gmailAccount).limit(1);
  return account ?? null;
}

/**
 * Only what a health line reads. The sealed refresh token is not selected, so a page that just
 * says how the connection is doing never carries it.
 */
export async function gmailHealthRow(db: Db): Promise<HealthRow | null> {
  const [account] = await db.select({
    email: gmailAccount.email,
    lastSuccessAt: gmailAccount.lastSuccessAt,
    needsReauth: gmailAccount.needsReauth,
    problem: gmailAccount.problem,
  }).from(gmailAccount).limit(1);
  return account ?? null;
}

/** The connected Gmail address, without selecting the refresh token. Empty when Gmail isn't connected. */
export async function connectedMailbox(db: Db): Promise<string> {
  const [account] = await db.select({ email: gmailAccount.email }).from(gmailAccount).limit(1);
  return account?.email ?? '';
}

/** Removes the connection and the cached emails. Emails already filed under jobs stay. */
export async function forgetAccount(db: Db): Promise<string | null> {
  const account = await getAccount(db);
  await db.transaction(async (tx) => {
    await tx.delete(gmailAccount);
    await tx.delete(gmailMessages);
  });
  return account ? unseal(account.refreshToken) : null;
}

export async function revoke(refreshToken: string): Promise<void> {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, { method: 'POST' }).catch(
    () => undefined,
  );
}
