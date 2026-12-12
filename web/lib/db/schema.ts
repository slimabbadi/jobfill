import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, jsonb, pgSequence, pgTable, primaryKey, real, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { STATUSES } from '@shared/types';
import { ACTIVITY_KINDS } from '../activity-kind';
import type { JobContact } from '../job-reference';

export const EMAIL_KINDS = ['received', 'interview', 'offer', 'rejected', 'unsorted'] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/**
 * The email states that belong to a job: filed against it, or waiting there for the owner's
 * check. Counting replies as new and showing them on the job page both read this list, so a
 * marker can never point at a reply the job page does not show.
 */
export const LINKED_EMAIL_STATES = ['accepted', 'pending'] as const;

const at = (name: string) => timestamp(name, { withTimezone: true });

export const jobSyncRevision = pgSequence('job_sync_revision');

export const jobs = pgTable('jobs', {
  /** Same id as in the extension, so both sides agree on which job is which. */
  id: text('id').primaryKey(),
  company: text('company').notNull(),
  title: text('title').notNull(),
  location: text('location').notNull(),
  url: text('url').notNull(),
  urlKey: text('url_key').notNull(),
  source: text('source').notNull(),
  status: text('status', { enum: STATUSES }).notNull(),
  notes: text('notes').notNull(),
  appliedAt: at('applied_at'),
  createdAt: at('created_at').notNull(),
  updatedAt: at('updated_at').notNull(),
  /** Deleted jobs stay as markers so a later sync can't bring them back. */
  deletedAt: at('deleted_at'),
  revision: bigint('revision', { mode: 'number' }).notNull().default(0),
}, (t) => [index('jobs_revision').on(t.revision)]);

export const jobAliases = pgTable('job_aliases', {
  id: text('id').primaryKey(),
  jobId: text('job_id').notNull().references(() => jobs.id),
});

export const deviceTokens = pgTable('device_tokens', {
  id: text('id').primaryKey(),
  hash: text('hash').notNull().unique(),
  name: text('name').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  lastUsedAt: at('last_used_at'),
});

/**
 * One thing the owner scheduled around a job: a follow-up, the application deadline, or an
 * interview. Web-only, so it is never synced to the extension, and nothing here changes a
 * job's status on its own: it moves only when the owner completes or reopens an item.
 */
export const jobActivities = pgTable(
  'job_activities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: text('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ACTIVITY_KINDS }).notNull(),
    /** Calendar day in the owner's time zone, as 2026-12-14. A day, never a moment in time. */
    day: date('day', { mode: 'string' }).notNull(),
    /** Wall-clock time as entered, 14:30. Interviews only; the other kinds are date-only. */
    time: text('time'),
    notes: text('notes').notNull().default(''),
    /** Set when the owner marks an item done, cleared on reopen. */
    completedAt: at('completed_at'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('job_activities_due').on(t.day).where(sql`${t.completedAt} IS NULL`),
    index('job_activities_job').on(t.jobId),
  ],
);

/**
 * When the owner last opened one job, so a reply that arrived afterwards can be marked as new
 * on Today and the board. Web-only and display-only: it never touches a job's status or an
 * email's state, and opening a job changes nothing else.
 */
export const jobViews = pgTable('job_views', {
  jobId: text('job_id').primaryKey().references(() => jobs.id, { onDelete: 'cascade' }),
  viewedAt: at('viewed_at').notNull().defaultNow(),
});

/**
 * Saved posting text and recruiter contacts for one job, at most one row per job. Web-only like
 * the schedule: never synced to the extension, and never touching a job's status. An empty value
 * is not stored — clearing both halves in the panel removes the row.
 */
export const jobReferences = pgTable('job_references', {
  jobId: text('job_id').primaryKey().references(() => jobs.id, { onDelete: 'cascade' }),
  description: text('description').notNull().default(''),
  contacts: jsonb('contacts').$type<JobContact[]>().notNull().default([]),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

export const statusEvents = pgTable(
  'status_events',
  {
    id: text('id').primaryKey(),
    jobId: text('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
    status: text('status', { enum: STATUSES }).notNull(),
    at: at('at').notNull(),
  },
  (t) => [index('status_events_job').on(t.jobId)],
);

/**
 * One status timestamp the server moved or the owner corrected. Sync pushes can still carry the
 * old (status, at) from an extension that has not pulled the correction yet; the merge drops it, so
 * a correction never returns as a second event. Narrow and per job: the primary key is also the
 * lookup index, and the row disappears with its job.
 */
export const supersededStatusEvents = pgTable(
  'superseded_status_events',
  {
    jobId: text('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
    status: text('status', { enum: STATUSES }).notNull(),
    at: at('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.status, t.at] })],
);

export const emails = pgTable(
  'emails',
  {
    /** Gmail's message id, which makes delivering the same email twice harmless. */
    id: text('id').primaryKey(),
    from: text('from').notNull(),
    subject: text('subject').notNull(),
    excerpt: text('excerpt').notNull(),
    receivedAt: at('received_at').notNull(),
    /**
     * When Jobfill found the email, which is what "since you last looked" counts. A reply can be
     * days old when a job is added or a search reaches it, so receivedAt would hide it.
     */
    filedAt: at('filed_at').notNull().defaultNow(),
    kind: text('kind', { enum: EMAIL_KINDS }).notNull(),
    /** The phrase word matching found. Empty when it found none. */
    phrase: text('phrase').notNull(),
    /** What word matching read the email as, when it found a phrase. Differs from kind when it disagrees with the model. */
    wordsKind: text('words_kind', { enum: EMAIL_KINDS }),
    /** The model that judged the kind. Empty for word matching. */
    judgedBy: text('judged_by').notNull().default(''),
    /** How sure the model was, from 0 to 1. */
    confidence: real('confidence'),
    /** The model's one-line reason, when it gives one. */
    reason: text('reason').notNull().default(''),
    jobId: text('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    /** For an application found in the mail that isn't on the board yet: the company and role it seems to be for. */
    company: text('company').notNull().default(''),
    role: text('role').notNull().default(''),
    /** found: an application not on the board yet, waiting to be added. */
    state: text('state', { enum: ['pending', 'found', 'accepted', 'ignored'] }).notNull(),
  },
  (t) => [index('emails_state').on(t.state), index('emails_job').on(t.jobId)],
);

/**
 * Job emails read from Gmail, kept a year so a job added later still finds its emails.
 * A row without fetchedAt is waiting to be downloaded.
 */
export const gmailMessages = pgTable(
  'gmail_messages',
  {
    id: text('id').primaryKey(),
    from: text('from').notNull().default(''),
    subject: text('subject').notNull().default(''),
    text: text('text').notNull().default(''),
    receivedAt: at('received_at'),
    queuedAt: at('queued_at').notNull().defaultNow(),
    fetchedAt: at('fetched_at'),
    /** When it was checked for an application not on the board, so the model is asked once. */
    judgedAt: at('judged_at'),
  },
  (t) => [
    index('gmail_messages_queue').on(t.fetchedAt, t.queuedAt),
    index('gmail_messages_received').on(t.receivedAt),
    index('gmail_messages_discovery').on(t.receivedAt.desc().nullsFirst())
      .where(sql`${t.fetchedAt} IS NOT NULL AND ${t.judgedAt} IS NULL`),
  ],
);

/** The connected Gmail account and how far the sync got. At most one row. */
export const gmailAccount = pgTable('gmail_account', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  /** Encrypted with a key derived from BETTER_AUTH_SECRET. */
  refreshToken: text('refresh_token').notNull(),
  /** Every job email received before this has been listed. */
  listedUntil: at('listed_until'),
  /** Every job email received after this has been listed. */
  searchedFrom: at('searched_from'),
  lastRunAt: at('last_run_at'),
  /**
   * The last run that finished a history read or search without an error. Kept apart from
   * lastRunAt, which a failed run also sets, so Settings and Today never claim mail was read
   * when it was not.
   */
  lastSuccessAt: at('last_success_at'),
  /** Set when Gmail asks us to slow down. */
  pausedUntil: at('paused_until'),
  /** Where Gmail's change history was last read up to. Empty until the first search is done. */
  historyId: text('history_id'),
  /** When Gmail stops pushing new mail to the worker, unless the watch is renewed. */
  watchExpiresAt: at('watch_expires_at'),
  problem: text('problem').notNull().default(''),
  /**
   * Google no longer accepts the stored token (it was revoked or expired), so only connecting
   * again can resume reading. Set by the worker, cleared by a successful run or a new connection.
   */
  needsReauth: boolean('needs_reauth').notNull().default(false),
});

export type Job = typeof jobs.$inferSelect;
export type Email = typeof emails.$inferSelect;
export type Activity = typeof jobActivities.$inferSelect;
export type JobReferenceRow = typeof jobReferences.$inferSelect;

export const JUDGES = ['words', 'jev', 'chat'] as const;
export type JudgeName = (typeof JUDGES)[number];

/** Settings and sync metadata for this instance. One row. */
export const appSettings = pgTable('app_settings', {
  id: text('id').primaryKey(),
  /** What decides whether an email is a rejection, offer, interview or receipt. */
  judge: text('judge', { enum: JUDGES }).notNull().default('words'),
  syncEpoch: uuid('sync_epoch').notNull().defaultRandom(),
});

export const WAITLIST_LOCALES = ['de', 'en'] as const;
export type WaitlistLocale = (typeof WAITLIST_LOCALES)[number];

/** People who asked to hear about Jobfill Cloud. Public sign-ups, unrelated to the owner's data. */
export const waitlistSignups = pgTable(
  'waitlist_signups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Trimmed and lowercased before it is stored, so the unique index catches repeats. */
    email: text('email').notNull(),
    locale: text('locale', { enum: WAITLIST_LOCALES }).notNull(),
    /** Which wording of the data notice the person agreed to. */
    consentVersion: text('consent_version').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    /** Set once they confirm the address; double opt-in is not sent yet. */
    confirmedAt: at('confirmed_at'),
  },
  (t) => [
    uniqueIndex('waitlist_signups_email').on(t.email),
    check('waitlist_signups_email_normalized', sql`${t.email} = lower(btrim(${t.email}))`),
    check('waitlist_signups_locale', sql`${t.locale} in ('de', 'en')`),
  ],
);
