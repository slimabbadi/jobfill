/**
 * Keeps Jobfill up to date with Gmail. Gmail pushes a note to Pub/Sub when the inbox changes; the
 * worker then reads what arrived, files job emails, and tells open pages to refresh. Run it next
 * to the web app with `pnpm worker`.
 */
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { PubSub } from '@google-cloud/pubsub';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { db } from '../lib/db';
import { gmailAccount } from '../lib/db/schema';
import type { LiveGmailClient } from '../lib/gmail-account';
import { getAccount, gmailClient, unseal } from '../lib/gmail-account';
import { discoverCached } from '../lib/emails';
import { syncGmail } from '../lib/gmail-sync';
import { currentJudge } from '../lib/judge';
import { CHANNEL, notify } from '../lib/live';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set. See web/README.md.`);
  return value;
}

const TOPIC = required('GMAIL_TOPIC');
const SUBSCRIPTION = required('PUBSUB_SUBSCRIPTION');
required('DATABASE_URL');

type Account = NonNullable<Awaited<ReturnType<typeof getAccount>>>;

// One client per connected token, so its access token is reused between checks.
let client: { sealed: string; gmail: LiveGmailClient } | null = null;
function gmailFor(account: Account): LiveGmailClient {
  if (client?.sealed !== account.refreshToken) {
    client = { sealed: account.refreshToken, gmail: gmailClient(unseal(account.refreshToken)) };
  }
  return client.gmail;
}

/** A watch lasts 7 days. Renewed once a day, as Gmail recommends. */
async function keepWatching(account: Account, gmail: LiveGmailClient): Promise<void> {
  if (account.watchExpiresAt && account.watchExpiresAt.getTime() - Date.now() > 6 * DAY) return;
  const { expiresAt } = await gmail.watch(TOPIC);
  await db.update(gmailAccount).set({ watchExpiresAt: expiresAt }).where(eq(gmailAccount.id, account.id));
  console.log(`Watching the inbox until ${expiresAt.toISOString()}`);
}

let backlog: NodeJS.Timeout | undefined;

async function checkOnce(reason: string): Promise<void> {
  const account = await getAccount(db);
  if (!account) return;
  const gmail = gmailFor(account);
  // Without the watch, the hourly check still finds new mail, only later.
  await keepWatching(account, gmail).catch((error) =>
    console.error('Could not watch the inbox:', error instanceof Error ? error.message : error),
  );
  // Read each time, so a change in Settings applies to the next email.
  const judge = await currentJudge(db);
  const result = await syncGmail(db, gmail, { judge });
  // Emails downloaded before discovery existed: checked once each, a few per check.
  const past = result.state === 'done' ? await discoverCached(db, judge) : { checked: 0, found: 0, left: 0 };
  console.log(
    `${new Date().toISOString()} ${reason}: ${result.state}, ${result.listed} new, ` +
      `${result.downloaded} read, ${result.filed} filed, ${result.waiting} waiting; ` +
      `${past.checked} older checked, ${past.found} applications found, ${past.left} left`,
  );
  await notify(db, CHANNEL.changed);
  clearTimeout(backlog);
  // Older mail is read a few at a time, so Gmail sees a trickle.
  if ((result.waiting > 0 || past.left > 0) && (result.state === 'done' || result.state === 'paused')) {
    backlog = setTimeout(() => check('backlog'), 2 * MINUTE);
  }
}

// One check at a time. A request during a check runs once more right after it.
let running = false;
let again = false;
function check(reason: string): void {
  if (running) {
    again = true;
    return;
  }
  running = true;
  checkOnce(reason)
    .catch((error) => console.error('Gmail check failed', error))
    .finally(() => {
      running = false;
      if (again) {
        again = false;
        check('new mail');
      }
    });
}

function listenToGmail() {
  const subscription = new PubSub().subscription(SUBSCRIPTION);
  // The note only says the inbox changed. The check reads what changed from Gmail's history.
  subscription.on('message', (message) => {
    message.ack();
    check('new mail');
  });
  subscription.on('error', (error) => {
    console.error('Lost the Pub/Sub connection, retrying in a minute:', error.message);
    subscription.removeAllListeners();
    subscription.close().catch((error) => console.error('Could not close the Pub/Sub subscription:', error));
    setTimeout(listenToGmail, MINUTE);
  });
  return subscription;
}

/** "Check now" in Settings arrives here. */
async function listenToApp(): Promise<Client> {
  const listener = new Client({ connectionString: process.env.DATABASE_URL });
  listener.on('notification', () => check('asked'));
  listener.on('error', (error) => {
    console.error('Lost the database connection:', error.message);
    if (process.env.NODE_ENV === 'production') process.exit(1);
    listener.end().catch((error) => console.error('Could not close the database listener:', error));
    setTimeout(() => void listenToApp().catch((e) => console.error(e)), 5000);
  });
  await listener.connect();
  await listener.query(`LISTEN ${CHANNEL.sync}`);
  return listener;
}

const listener = await listenToApp();
listenToGmail();
check('start');
// In case a push was missed. Reading the history costs one request when nothing changed.
setInterval(() => check('hourly'), 60 * MINUTE);
console.log('Jobfill worker is running.');

if (process.env.NODE_ENV === 'production') {
  const health = async (response: ServerResponse) => {
    try {
      await listener.query('SELECT 1');
      response.writeHead(204).end();
    } catch {
      response.writeHead(503).end();
    }
  };
  createServer((_, response) => {
    health(response).catch((error) => {
      console.error('Health check failed:', error);
      response.destroy();
    });
  }).listen(3401, '127.0.0.1');
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(0));
