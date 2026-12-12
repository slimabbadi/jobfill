import { describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@/lib/db/schema';
import { addJob } from '@/lib/jobs';
import { guessMapping, parseCsv } from '@/lib/csv-file';
import { importCsv, previewCsvImport } from '@/lib/csv-import';
import { testDatabase } from './fixtures/database';

const queries: string[] = [];
const db = testDatabase(queries);
const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };

const HEADERS = ['Company', 'Role', 'Location', 'Status', 'Applied', 'Source', 'URL', 'Notes', 'Salary', 'Arrangement', 'Tags', 'Favourite'];
const mapping = {
  company: 0, title: 1, location: 2, status: 3, applied: 4, source: 5, url: 6,
  notes: 7, salary: 8, arrangement: 9, tags: 10, favourite: 11,
};
const row = (over: Partial<Record<number, string>> = {}) =>
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((index) => over[index] ?? '');

const input = (rows: string[][], withStatus = false) => ({ headers: HEADERS, rows, mapping, withStatus });
const now = new Date('2026-12-12T10:00:00Z');

describe('CSV parsing and mapping', () => {
  it('reads quoted cells, escaped quotes, newlines inside a cell and a byte order mark', () => {
    const parsed = parseCsv('\uFEFFCompany,Role,Notes\r\n"Müller & Söhne, GmbH","Engineer","Said ""hi"", then\nwaited"\r\n');
    expect(parsed.headers).toEqual(['Company', 'Role', 'Notes']);
    expect(parsed.rows).toEqual([['Müller & Söhne, GmbH', 'Engineer', 'Said "hi", then\nwaited']]);
  });

  it('matches common column names, English and German', () => {
    expect(guessMapping(['Firma', 'Stellenbezeichnung', 'Ort', 'Gehalt', 'Arbeitsmodell', 'Schlagwörter']))
      .toEqual({ company: 0, title: 1, location: 2, salary: 3, arrangement: 4, tags: 5 });
    expect(guessMapping(['Company', 'Job title', 'Applied date', 'Salary', 'Tags', 'Favorite']))
      .toEqual({ company: 0, title: 1, applied: 2, salary: 3, tags: 4, favourite: 5 });
    expect(guessMapping(['Arbeitgeber', 'Stelle', 'Bewerbungsdatum', 'Quelle']))
      .toEqual({ company: 0, title: 1, applied: 2, source: 3 });
  });
});

describe('CSV import', () => {
  it('rejects malformed rows with reasons and writes nothing on a dry run', async () => {
    const preview = await previewCsvImport(db, input([
      row({ 0: 'Acme', 1: 'Developer' }),
      row({ 2: 'Berlin' }),
      row({ 0: 'Bad link', 6: 'javascript:alert(1)' }),
      row({ 0: 'Bad status', 3: 'Maybe' }),
      row({ 0: 'Bad date', 3: 'Applied', 4: '12/01/2026' }),
      row({ 0: 'No date', 3: 'Applied' }),
      row({ 0: 'Bad place', 9: 'Moon base' }),
    ]), now);

    expect(preview.ready).toBe(1);
    expect(preview.rejected).toEqual([
      { line: 3, reason: 'Needs a company or a role.' },
      { line: 4, reason: 'Link is not an http(s) address.' },
      { line: 5, reason: 'Unknown status “Maybe”.' },
      { line: 6, reason: 'Applied date is not a day in YYYY-MM-DD form.' },
      { line: 7, reason: 'Status “Applied” needs an applied date.' },
      { line: 8, reason: 'Unknown arrangement “Moon base”. Use on-site, hybrid or remote.' },
    ]);
    expect(await db.$count(schema.jobs)).toBe(0);
    expect(await db.$count(schema.statusEvents)).toBe(0);
  });

  it('imports the valid rows together and reports the rejected ones', async () => {
    const result = await importCsv(db, input([
      row({ 0: 'Acme', 1: 'Developer', 2: 'Berlin', 6: 'https://acme.example/jobs/1', 8: '80–95k €', 9: 'remote', 10: 'Frontend, Berlin', 11: 'yes', 7: 'Ask about visa' }),
      row({ 0: 'Initech', 1: 'Engineer', 3: 'Applied', 4: '2026-12-01', 5: 'LinkedIn' }),
      row({ 2: 'Berlin' }),
    ]), now);

    expect(result).toMatchObject({ added: 2, withStatus: 0, saved: 2 });
    expect(result.rejected).toEqual([{ line: 4, reason: 'Needs a company or a role.' }]);
    const jobs = await db.select().from(schema.jobs).orderBy(sql`${schema.jobs.company}`);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      company: 'Acme', title: 'Developer', location: 'Berlin', source: 'acme.example',
      salary: '80–95k €', arrangement: 'remote', tags: ['Frontend', 'Berlin'], favourite: true,
      status: 'saved', appliedAt: null, notes: 'Ask about visa',
    });
    // A status the owner did not confirm leaves the row saved and unsent, whatever the file said.
    expect(jobs[1]).toMatchObject({ company: 'Initech', status: 'saved', appliedAt: null });
    const events = await db.select().from(schema.statusEvents);
    expect(events.map((event) => event.status)).toEqual(['saved', 'saved']);
  });

  it('keeps the file’s status and timeline when the owner confirms it', async () => {
    const result = await importCsv(db, input([
      row({ 0: 'Offered', 1: 'Engineer', 3: 'Offer', 4: '2026-12-01' }),
    ], true), now);

    expect(result).toMatchObject({ added: 1, withStatus: 1, saved: 0 });
    const [job] = await db.select().from(schema.jobs);
    expect(job).toMatchObject({ status: 'offer' });
    expect(job.appliedAt?.toISOString().slice(0, 10)).toBe('2026-12-01');
    const events = await db.select({ status: schema.statusEvents.status })
      .from(schema.statusEvents).where(eq(schema.statusEvents.jobId, job.id))
      .orderBy(schema.statusEvents.at);
    expect(events.map((event) => event.status)).toEqual(['applied', 'offer']);
  });

  it('leaves an existing job alone, by link or by company and role, and keeps the first repeated row', async () => {
    const existing = (await addJob(db, {
      ...blank, company: 'Acme', title: 'Developer', url: 'https://acme.example/jobs/1',
    }, 'saved')).id;
    const preview = await previewCsvImport(db, input([
      row({ 0: 'Different name', 1: 'Different role', 6: 'https://www.acme.example/jobs/1/apply' }),
      row({ 0: 'Acme', 1: 'Developer', 6: 'https://other.example/jobs/9' }),
      row({ 0: 'New Co', 1: 'Designer', 6: 'https://new.example/jobs/1' }),
      row({ 0: 'New Co', 1: 'Designer', 6: 'https://new.example/jobs/2' }),
    ]), now);
    expect(preview.ready).toBe(1);
    expect(preview.duplicates).toEqual([
      { line: 2, reason: 'Already on your board, so it was left as it is.' },
      { line: 3, reason: 'Already on your board, so it was left as it is.' },
      { line: 5, reason: 'Repeated earlier in this file.' },
    ]);

    const result = await importCsv(db, input([
      row({ 0: 'Different name', 1: 'Different role', 6: 'https://www.acme.example/jobs/1/apply' }),
      row({ 0: 'Acme', 1: 'Developer', 6: 'https://other.example/jobs/9' }),
      row({ 0: 'New Co', 1: 'Designer' }),
    ]), now);
    expect(result).toMatchObject({ added: 1 });
    expect(await db.$count(schema.jobs)).toBe(2);
    const rows = await db.select({ company: schema.jobs.company, title: schema.jobs.title }).from(schema.jobs);
    // The existing row was never overwritten.
    expect(rows).toContainEqual({ company: 'Acme', title: 'Developer' });
    expect(rows).toContainEqual({ company: 'New Co', title: 'Designer' });
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.id, existing)))[0]).toMatchObject({ company: 'Acme' });
  });

  it('rolls the whole file back when one insert fails, leaving no partial write', async () => {
    await db.execute(sql`alter table "jobs" add constraint "no_boom" check ("title" <> 'BOOM')`);
    const rows = [
      row({ 0: 'First', 1: 'Good' }),
      row({ 0: 'Second', 1: 'BOOM' }),
      row({ 0: 'Third', 1: 'Also good' }),
    ];

    await expect(importCsv(db, input(rows), now)).rejects.toThrow();
    expect(await db.$count(schema.jobs)).toBe(0);
    expect(await db.$count(schema.statusEvents)).toBe(0);
  });

  it('refuses a mapping with neither company nor role, before reading any row', async () => {
    await expect(previewCsvImport(db, {
      headers: ['Notes'], rows: [['Just a note']], mapping: { notes: 0 }, withStatus: false,
    }, now)).rejects.toThrow('Map a Company or Role column before importing.');
    expect(await db.$count(schema.jobs)).toBe(0);
  });
});
