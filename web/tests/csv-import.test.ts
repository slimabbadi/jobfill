import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@/lib/db/schema';
import { addJob } from '@/lib/jobs';
import { dayOf } from '@/lib/dates';
import { stageSpans } from '@/lib/analytics';
import {
  MAX_CSV_BYTES, MAX_CSV_ROWS, csvFileSizeError, detectDelimiter, guessMapping, parseCsv,
  type ParsedCsvRow,
} from '@/lib/csv-file';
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

const input = (rows: string[][] | ParsedCsvRow[], withStatus = false) => ({
  headers: HEADERS,
  rows: rows.map((entry, index) => (Array.isArray(entry) ? { line: index + 2, cells: entry } : entry)),
  mapping,
  withStatus,
});
const now = new Date('2026-12-12T10:00:00Z');

describe('CSV parsing and mapping', () => {
  it('reads quoted cells, escaped quotes, newlines inside a cell and a byte order mark', () => {
    const parsed = parseCsv('\uFEFFCompany,Role,Notes\r\n"Müller & Söhne, GmbH","Engineer","Said ""hi"", then\nwaited"\r\n');
    expect(parsed.delimiter).toBe(',');
    expect(parsed.error).toBeUndefined();
    expect(parsed.headers).toEqual(['Company', 'Role', 'Notes']);
    expect(parsed.rows).toEqual([{ line: 2, cells: ['Müller & Söhne, GmbH', 'Engineer', 'Said "hi", then\nwaited'] }]);
  });

  it('detects a semicolon or tab header', () => {
    expect(detectDelimiter('Company;Role;Notes\nAcme;Engineer;Hi')).toBe(';');
    expect(detectDelimiter('Company\tRole\nAcme\tEngineer')).toBe('\t');
    expect(detectDelimiter('Company,Role\nAcme;Engineer')).toBe(',');
    expect(parseCsv('Company;Role\n"Acme, Inc.";Engineer').rows)
      .toEqual([{ line: 2, cells: ['Acme, Inc.', 'Engineer'] }]);
  });

  it('records the physical line a step starts on, past blank lines and multi-line cells', () => {
    const parsed = parseCsv('Company,Role\n\nAcme,"Line one\nLine two"\n\nBeta,Dev\n');
    expect(parsed.rows).toEqual([
      { line: 3, cells: ['Acme', 'Line one\nLine two'] },
      { line: 6, cells: ['Beta', 'Dev'] },
    ]);
  });

  it('treats a quote in the middle of a cell as text and reports an unterminated quote', () => {
    expect(parseCsv('Company,Role\nAcme,Senior "Engineer"').rows).toEqual([
      { line: 2, cells: ['Acme', 'Senior "Engineer"'] },
    ]);
    expect(parseCsv('Company,Role\nAcme,"Engineer').error).toMatch(/ends inside a quoted cell/);
    expect(parseCsv('Company,Role\n"Acme,Engineer').error).toMatch(/ends inside a quoted cell/);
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
  it('needs an applied date only when the file’s status is kept', async () => {
    const noDate = (company: string) => [row({ 0: company, 1: 'Engineer', 3: 'Applied' })];

    // Saved as it stands when the status is not kept, exactly as the checkbox hint says.
    const savedPreview = await previewCsvImport(db, input(noDate('Saved no date'), false), now);
    expect(savedPreview).toMatchObject({ ready: 1, rejected: [] });
    const saved = await importCsv(db, input(noDate('Saved no date'), false), now);
    expect(saved).toMatchObject({ added: 1, withStatus: 0, saved: 1 });
    const [savedJob] = await db.select().from(schema.jobs).where(eq(schema.jobs.company, 'Saved no date'));
    expect(savedJob).toMatchObject({ status: 'saved', appliedAt: null });

    // A malformed status and date are discarded with the status, not used to reject the row.
    const discarded = await importCsv(db, input([
      row({ 0: 'Discarded bad status', 1: 'Engineer', 3: 'Maybe', 4: 'not-a-day' }),
    ], false), now);
    expect(discarded).toMatchObject({ added: 1, rejected: [] });
    expect((await db.select().from(schema.jobs).where(eq(schema.jobs.company, 'Discarded bad status')))[0])
      .toMatchObject({ status: 'saved', appliedAt: null });

    // The same row cannot keep a status it has no date for.
    const kept = await importCsv(db, input(noDate('Kept no date'), true), now);
    expect(kept.added).toBe(0);
    expect(kept.rejected).toEqual([
      { line: 2, reason: 'Status “Applied” needs an applied date.' },
    ]);
  });

  it('imports the valid row and rejects the date-less applied row when status is kept', async () => {
    const result = await importCsv(db, input([
      row({ 0: 'Kept valid', 1: 'Engineer' }),
      row({ 0: 'Kept no date', 1: 'Engineer', 3: 'Applied' }),
    ], true), now);

    expect(result).toMatchObject({ added: 1, rejected: [{ line: 3, reason: 'Status “Applied” needs an applied date.' }] });
    expect((await db.select().from(schema.jobs)).map((job) => job.company)).toEqual(['Kept valid']);
  });

  it('strips control characters from free text but refuses them in a link', async () => {
    const result = await importCsv(db, input([
      row({
        0: 'A\u0001cme', 1: 'Dev\u0000eloper', 2: 'Ber\u0007lin',
        6: 'https://acme.example/jobs/1', 7: 'Pasted from PDF\fpage 2',
        8: '9\u00000k €', 10: ' Front\u0001end , Berlin ',
      }),
      row({ 0: 'Bad link', 6: 'https://acme.example/\u0001x' }),
    ], false), now);

    expect(result.added).toBe(1);
    expect(result.rejected).toEqual([{ line: 3, reason: 'Link contains an invisible character.' }]);
    const [job] = await db.select().from(schema.jobs);
    expect(job).toMatchObject({
      company: 'Acme', title: 'Developer', location: 'Berlin',
      notes: 'Pasted from PDFpage 2', salary: '90k €', tags: ['Frontend', 'Berlin'],
    });
  });

  it('rejects malformed rows with reasons and writes nothing on a dry run', async () => {
    const preview = await previewCsvImport(db, input([
      row({ 0: 'Acme', 1: 'Developer' }),
      row({ 2: 'Berlin' }),
      row({ 0: 'Bad link', 6: 'javascript:alert(1)' }),
      row({ 0: 'Bad status', 3: 'Maybe' }),
      row({ 0: 'Bad date', 3: 'Applied', 4: '12/01/2026' }),
      row({ 0: 'No date', 3: 'Applied' }),
      row({ 0: 'Bad place', 9: 'Moon base' }),
    ], true), now);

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

  it('keeps the file’s status on the file’s day, with one event and no invented stage span', async () => {
    const result = await importCsv(db, input([
      row({ 0: 'Offered', 1: 'Engineer', 3: 'Offer', 4: '2026-12-01' }),
      row({ 0: 'Interviewed', 1: 'Engineer', 3: 'Interviewing', 4: '2026-12-03' }),
    ], true), now);

    expect(result).toMatchObject({ added: 2, withStatus: 2, saved: 0 });
    const jobs = await db.select().from(schema.jobs);
    for (const job of jobs) {
      expect(dayOf(job.appliedAt!)).toBe(job.company === 'Offered' ? '2026-12-01' : '2026-12-03');
      const events = await db.select({ status: schema.statusEvents.status, at: schema.statusEvents.at })
        .from(schema.statusEvents).where(eq(schema.statusEvents.jobId, job.id));
      expect(events).toHaveLength(1);
      expect(events[0].status).toBe(job.status);
      // The import never invents a later event, and never dates one before the application.
      expect(events[0].at.getTime()).toBeLessThanOrEqual(now.getTime());
      expect(events[0].at.getTime()).toBeGreaterThanOrEqual(job.appliedAt!.getTime());
      // One event means the imported row contributes no completed stage span.
      expect(stageSpans(events)).toEqual([]);
    }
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

  it('writes a batch of rows with one insert per table per chunk, not one per row', async () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      row({ 0: `Batch ${index}`, 1: 'Engineer' }));
    queries.length = 0;

    expect((await importCsv(db, input(rows), now)).added).toBe(12);

    // Advisory lock, existing-jobs read, one jobs insert and one events insert.
    expect(queries).toHaveLength(4);
    expect(queries.filter((query) => /^insert into "jobs"/i.test(query))).toHaveLength(1);
    expect(queries.filter((query) => /^insert into "status_events"/i.test(query))).toHaveLength(1);
  });

  it('chunks past one insert without reaching the bind-parameter limit', async () => {
    const rows = Array.from({ length: 501 }, (_, index) =>
      row({ 0: `Chunk ${index}`, 1: 'Engineer' }));
    queries.length = 0;

    expect((await importCsv(db, input(rows), now)).added).toBe(501);

    // 500 + 1: two inserts for each table, not one per row and not one oversized statement.
    expect(queries.filter((query) => /^insert into "jobs"/i.test(query))).toHaveLength(2);
    expect(queries.filter((query) => /^insert into "status_events"/i.test(query))).toHaveLength(2);
  });

  it('imports a file at the documented row limit', async () => {
    const rows = Array.from({ length: MAX_CSV_ROWS }, (_, index) =>
      row({ 0: `Limit ${index}`, 1: 'Engineer' }));

    expect((await importCsv(db, input(rows), now)).added).toBe(MAX_CSV_ROWS);
  });

  it('refuses a mapping with neither company nor role, before reading any row', async () => {
    await expect(previewCsvImport(db, {
      headers: ['Notes'], rows: [{ line: 2, cells: ['Just a note'] }], mapping: { notes: 0 }, withStatus: false,
    }, now)).rejects.toThrow('Map a Company or Role column before importing.');
    expect(await db.$count(schema.jobs)).toBe(0);
  });

  it('refuses an oversized file before reading it, in line with the server action limit', () => {
    expect(csvFileSizeError(MAX_CSV_BYTES)).toBeNull();
    expect(csvFileSizeError(MAX_CSV_BYTES + 1)).toBe('That file is 2.0 MB. Choose a CSV up to 2 MB, or split it into smaller files.');
  });

  it('never throws on arbitrary cells: every row is imported or rejected with a reason', async () => {
    const cell = fc.oneof(
      fc.string({ maxLength: 40 }),
      fc.constantFrom('\u0000', '\u0001', '\u0007', '\u007F', '\t', '\n', '"', ',', ';', '=', ''),
    );
    await fc.assert(fc.asyncProperty(
      fc.array(fc.array(cell, { minLength: 12, maxLength: 12 }), { minLength: 1, maxLength: 5 }),
      async (rows) => {
        const parsedRows = rows.map((cells, index) => ({ line: index + 2, cells }));
        const result = await importCsv(db, input(parsedRows), now);
        expect(result.added + result.rejected.length + result.duplicates.length).toBe(parsedRows.length);
        for (const rejection of [...result.rejected, ...result.duplicates]) {
          expect(rejection.line).toBeGreaterThanOrEqual(2);
          expect(rejection.reason.length).toBeGreaterThan(0);
        }
      },
    ), { numRuns: 40 });
  });
});
