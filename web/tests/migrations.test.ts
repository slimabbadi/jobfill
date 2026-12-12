import { afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import * as schema from '@/lib/db/schema';
import { jobCard, listJobCards } from '@/lib/jobs';

// The migrations as the server runs them, applied one file at a time so the state before this
// change can be seeded and the file can be checked against it.
const files = readMigrationFiles({ migrationsFolder: 'drizzle' });

async function apply(memory: PGlite, migration: { sql: string[] }) {
  for (const statement of migration.sql) await memory.exec(statement);
}

/**
 * A change that only adds columns and tables is easy to get right for new rows and wrong for the
 * ones already there. This seeds the database as it was before the change, applies the change,
 * and asserts that nothing old is presented as new.
 */
describe('the reply and Gmail migration', () => {
  const memory = new PGlite();
  afterAll(() => memory.close());

  it('treats what already happened as seen, and backfills what the old rows said', async () => {
    // Everything before this change.
    for (const migration of files.slice(0, -1)) await apply(memory, migration);

    const received = '2026-11-01T08:00:00Z';
    const runAt = new Date('2026-12-01T09:00:00Z');
    await memory.exec(`
      INSERT INTO jobs (id, company, title, location, url, url_key, source, status, notes, applied_at, created_at, updated_at, deleted_at)
      VALUES
        ('live', 'Acme', 'Engineer', '', '', '', '', 'applied', '', '${received}', '${received}', '${received}', NULL),
        ('gone', 'Gone Co', 'Engineer', '', '', '', '', 'applied', '', '${received}', '${received}', '${received}', '${received}');
      INSERT INTO emails (id, "from", subject, excerpt, received_at, kind, phrase, job_id, state)
      VALUES
        ('mail-pending', 'jobs@acme.example', 'Interview', '', '${received}', 'interview', '', 'live', 'pending'),
        ('mail-accepted', 'jobs@acme.example', 'Offer', '', '${received}', 'offer', '', 'live', 'accepted');
      INSERT INTO gmail_account (id, email, refresh_token, last_run_at, problem)
      VALUES
        ('a', 'owner@example.com', 'sealed', '${runAt.toISOString()}', ''),
        ('b', 'old@example.com', 'sealed', '${runAt.toISOString()}', 'Google disconnected Gmail. Connect it again below.');
    `);

    await apply(memory, files[files.length - 1]);
    const db = drizzle(memory, { schema });

    // Mail and jobs that existed before the change are not "new since you looked".
    const cards = (await listJobCards(db)).map(jobCard);
    expect(cards.find((job) => job.id === 'live')!.newReplies).toBe(0);
    const views = await db.select().from(schema.jobViews);
    expect(views.map((view) => view.jobId)).toEqual(['live']);
    // The seed is the moment the change runs, so nothing older can look newer than it.
    expect(Math.abs(views[0].viewedAt.getTime() - Date.now())).toBeLessThan(60_000);

    // Filing time is known from now on; for old rows the closest known moment is delivery.
    const mail = await db.select({ id: schema.emails.id, filedAt: schema.emails.filedAt }).from(schema.emails);
    expect(mail.map((email) => email.id).sort()).toEqual(['mail-accepted', 'mail-pending']);
    expect(mail.map((email) => email.filedAt.getTime())).toEqual([Date.parse(received), Date.parse(received)]);

    // The worker only records this from now on, so the old rows are read from their own fields.
    const accounts = await db.select().from(schema.gmailAccount);
    expect(accounts.find((account) => account.id === 'a')).toMatchObject({ lastSuccessAt: runAt, needsReauth: false });
    expect(accounts.find((account) => account.id === 'b')).toMatchObject({ lastSuccessAt: null, needsReauth: true });
  });
});
