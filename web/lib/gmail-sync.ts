import { desc, eq, isNull, lt } from 'drizzle-orm';
import { norm } from '@shared/text';
import type { Db } from './db';
import { gmailAccount, gmailMessages } from './db/schema';
import type { IncomingEmail } from './emails';
import { fileEmail } from './emails';
import { gmailMessage, readGmail } from './gmail';
import type { Judge } from './judge';
import { byWords } from './judge';
import { findMeaning } from './keywords';

/** What the sync needs from Gmail. Tests pass a fake. */
export interface GmailClient {
  /** Ids of messages matching a Gmail search, one page at a time. */
  list(query: string, pageToken?: string): Promise<{ ids: string[]; nextPageToken?: string }>;
  /** One message in Gmail's format=full shape, or null when it was deleted meanwhile. */
  get(id: string): Promise<unknown>;
  /** Where Gmail's change history stands now. */
  historyId(): Promise<string>;
  /** Messages added since a point in the history. Throws HistoryGone when Gmail no longer has it. */
  history(
    startHistoryId: string,
    pageToken?: string,
  ): Promise<{ added: { id: string; labelIds: string[] }[]; historyId: string; nextPageToken?: string }>;
}

/** Gmail keeps its change history for about a week. Older starting points have to search again. */
export class HistoryGone extends Error {}

/** A problem to show in Settings. Nothing is lost: the queue waits for the next run. */
export class GmailProblem extends Error {
  /** How long to leave Gmail alone, when it asked to slow down. */
  constructor(message: string, readonly pauseMs = 0) {
    super(message);
  }
}

const JOB_WORDS =
  'bewerbung bewerbungsprozess bewerbungsunterlagen vorstellungsgespräch kandidat kandidaten application applying ' +
  'applied interview candidate candidates candidacy hiring recruiting recruiter';
export const JOB_QUERY = `-in:sent -in:chats -category:promotions -category:social {${JOB_WORDS}}`;
/** New mail with these labels is never downloaded. The same mail the search leaves out. */
const SKIPPED_LABELS = new Set(['SENT', 'DRAFT', 'CHAT', 'SPAM', 'TRASH', 'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL']);
const JOB_WORD_LIST = JOB_WORDS.split(' ').map(norm);

/** Whether an email is about applying for jobs, judged on this machine. */
export function mentionsJob(email: Pick<IncomingEmail, 'subject' | 'text'>): boolean {
  const words = ` ${norm(`${email.subject} ${email.text}`)} `;
  return JOB_WORD_LIST.some((word) => words.includes(` ${word} `)) || !!findMeaning(`${email.subject}\n${email.text}`);
}

const DAY = 86_400_000;
export const KEEP_DAYS = 90;
/** Downloads per run. With a run every 2 minutes while mail waits, a 90-day backlog clears within hours. */
export const DOWNLOADS_PER_RUN = 20;
/** Lists again a little before the last run, for mail Gmail indexes late. */
const OVERLAP = 60 * 60 * 1000;
const TEXT_CHARS = 4000;

export interface SyncResult {
  state: 'done' | 'not_connected' | 'paused' | 'problem';
  listed: number;
  downloaded: number;
  filed: number;
  waiting: number;
}

interface Options {
  now?: Date;
  /** Decides what each email is. Word matching unless given. */
  judge?: Judge;
  /** Wait between downloads, so Gmail sees a trickle, not a burst. */
  pause?: () => Promise<void>;
}

const wait = (ms: number) => () => new Promise<void>((done) => setTimeout(done, ms));

/**
 * One sync run: list what arrived since the last run, queue the new messages, download a few, and
 * file them. Gmail is only asked for messages not already in the cache.
 */
export async function syncGmail(db: Db, gmail: GmailClient, options: Options = {}): Promise<SyncResult> {
  const now = options.now ?? new Date();
  const pause = options.pause ?? wait(250);
  const judge = options.judge ?? byWords;
  const result: SyncResult = { state: 'done', listed: 0, downloaded: 0, filed: 0, waiting: 0 };
  const [account] = await db.select().from(gmailAccount).limit(1);
  if (!account) return { ...result, state: 'not_connected' };
  if (account.pausedUntil && account.pausedUntil > now) return { ...result, state: 'paused' };
  const save = (values: Partial<typeof gmailAccount.$inferInsert>) =>
    db.update(gmailAccount).set(values).where(eq(gmailAccount.id, account.id));

  try {
    const queue = (ids: string[]) =>
      ids.length
        ? db
            .insert(gmailMessages)
            .values(ids.map((id) => ({ id, queuedAt: now })))
            .onConflictDoNothing()
            .returning({ id: gmailMessages.id })
            .then((added) => (result.listed += added.length))
        : null;

    let caughtUp = false;
    if (account.historyId) {
      // Exactly what arrived since the last run. Only fails when the last run is over a week ago.
      try {
        let historyId = account.historyId;
        let pageToken: string | undefined;
        do {
          const page = await gmail.history(account.historyId, pageToken);
          await queue(page.added.filter((m) => !m.labelIds.some((l) => SKIPPED_LABELS.has(l))).map((m) => m.id));
          historyId = page.historyId;
          pageToken = page.nextPageToken;
        } while (pageToken);
        await save({ historyId, listedUntil: now });
        caughtUp = true;
      } catch (error) {
        if (!(error instanceof HistoryGone)) throw error;
      }
    }
    if (!caughtUp) {
      // Read first, so mail arriving during the search is in the history next time.
      const historyId = await gmail.historyId();
      const from = account.listedUntil ? account.listedUntil.getTime() - OVERLAP : now.getTime() - KEEP_DAYS * DAY;
      const query = `${JOB_QUERY} after:${Math.floor(from / 1000)}`;
      let pageToken: string | undefined;
      do {
        const page = await gmail.list(query, pageToken);
        await queue(page.ids);
        pageToken = page.nextPageToken;
      } while (pageToken);
      await save({ historyId, listedUntil: now });
    }

    const waiting = await db
      .select({ id: gmailMessages.id })
      .from(gmailMessages)
      .where(isNull(gmailMessages.fetchedAt))
      // Newest first, so mail that just arrived doesn't wait behind the backlog.
      .orderBy(desc(gmailMessages.queuedAt))
      .limit(DOWNLOADS_PER_RUN);
    for (const [i, { id }] of waiting.entries()) {
      if (i) await pause();
      const parsed = gmailMessage.safeParse(await gmail.get(id));
      if (!parsed.success) {
        // Kept as read, so one odd or deleted message can't block the queue.
        await db.update(gmailMessages).set({ fetchedAt: now }).where(eq(gmailMessages.id, id));
        continue;
      }
      const email = readGmail(parsed.data);
      const cached = { from: email.from, subject: email.subject, text: email.text.slice(0, TEXT_CHARS) };
      // Filed first: if the run stops in between, the email is read again and filing it twice is harmless.
      const outcome = await fileEmail(db, { ...email, ...cached }, judge);
      // Other mail is remembered by id only, so it's never downloaded twice and never kept.
      const keep = outcome !== 'no_match' || mentionsJob(cached);
      await db
        .update(gmailMessages)
        .set({ ...(keep ? cached : {}), receivedAt: email.receivedAt, fetchedAt: now })
        .where(eq(gmailMessages.id, id));
      result.downloaded++;
      if (outcome === 'linked' || outcome === 'needs_review') result.filed++;
    }
    await save({ lastRunAt: now, pausedUntil: null, problem: '' });
  } catch (error) {
    const problem =
      error instanceof GmailProblem ? error : new GmailProblem('Gmail could not be reached. Trying again soon.');
    if (!(error instanceof GmailProblem)) console.error('Gmail sync failed', error);
    await save({
      lastRunAt: now,
      pausedUntil: problem.pauseMs ? new Date(now.getTime() + problem.pauseMs) : null,
      problem: problem.message,
    });
    result.state = 'problem';
  }

  await db.delete(gmailMessages).where(lt(gmailMessages.receivedAt, new Date(now.getTime() - KEEP_DAYS * DAY)));
  result.waiting = await waitingCount(db);
  return result;
}

/** Messages waiting to be downloaded. */
export function waitingCount(db: Db): Promise<number> {
  return db.$count(gmailMessages, isNull(gmailMessages.fetchedAt));
}
