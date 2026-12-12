import { asc, isNull } from 'drizzle-orm';
import type { Status } from '@shared/types';
import { urlKey } from '@shared/job';
import type { Db } from './db';
import { jobs, statusEvents } from './db/schema';
import {
  csvImportInput, mappingOf, planCsvImport, validateCsvRows,
  type CsvImportInput, type CsvRejection, type CsvRow, type ExistingJob,
} from './csv-file';
import { dayOf } from './dates';
import { writeJobs } from './jobs';

export * from './csv-file';

export interface CsvPreview {
  total: number;
  ready: number;
  rejected: CsvRejection[];
  duplicates: CsvRejection[];
  statuses: { status: Status; count: number }[];
}

async function existingJobs(db: Db): Promise<ExistingJob[]> {
  return db.select({ company: jobs.company, title: jobs.title, urlKey: jobs.urlKey })
    .from(jobs).where(isNull(jobs.deletedAt)).orderBy(asc(jobs.id));
}

/** The dry run: validates, resolves duplicates and reports, without writing anything. */
export async function previewCsvImport(db: Db, input: CsvImportInput, now = new Date()): Promise<CsvPreview> {
  const parsed = csvImportInput.parse(input);
  const mapping = mappingOf(parsed);
  if (mapping.company === undefined && mapping.title === undefined) {
    throw new Error('Map a Company or Role column before importing.');
  }
  const plan = planCsvImport(parsed.rows, mapping, await existingJobs(db), now, dayOf(now));
  return {
    total: parsed.rows.length,
    ready: plan.insert.length,
    rejected: plan.rejected,
    duplicates: plan.duplicates,
    statuses: plan.statuses,
  };
}

export interface CsvImportResult {
  added: number;
  rejected: CsvRejection[];
  duplicates: CsvRejection[];
  /** How many of the added jobs kept the file's status, and how many were saved instead. */
  withStatus: number;
  saved: number;
}

const sent = (status: Status) => status !== 'saved' && status !== 'filled';

/**
 * Writes the valid, non-duplicate rows in one transaction. Nothing is written when there is
 * nothing left, and a failure rolls the whole file back rather than leaving half of it behind.
 */
export async function importCsv(
  db: Db,
  input: CsvImportInput,
  now = new Date(),
): Promise<CsvImportResult> {
  const parsed = csvImportInput.parse(input);
  const mapping = mappingOf(parsed);
  if (mapping.company === undefined && mapping.title === undefined) {
    throw new Error('Map a Company or Role column before importing.');
  }
  // Validate before the lock and the write, so a malformed file never starts a transaction.
  const { rows: valid, rejected } = validateCsvRows(parsed.rows, mapping, now, dayOf(now));
  let duplicates: CsvRejection[] = [];
  let inserted = 0;
  let withStatus = 0;

  if (valid.length) {
    await writeJobs(db, async (tx) => {
      // Re-check against live rows inside the lock, so two imports can't add the same job.
      const plan = planCsvImport(parsed.rows, mapping, await existingJobs(tx), now, dayOf(now));
      duplicates = plan.duplicates;
      const additions: { row: CsvRow; status: Status }[] = plan.insert.map((row) => ({
        row,
        status: parsed.withStatus ? row.status : 'saved',
      }));
      for (const { row, status } of additions) {
        const id = crypto.randomUUID();
        const appliedAt = sent(status) ? row.appliedAt : null;
        await tx.insert(jobs).values({
          id,
          company: row.company,
          title: row.title,
          location: row.location,
          url: row.url,
          urlKey: row.url ? urlKey(row.url) : '',
          source: row.source,
          status,
          notes: row.notes,
          salary: row.salary,
          arrangement: row.arrangement,
          tags: row.tags,
          favourite: row.favourite,
          appliedAt,
          createdAt: now,
          updatedAt: now,
        });
        if (appliedAt && status !== 'applied') {
          await tx.insert(statusEvents).values([
            { id: crypto.randomUUID(), jobId: id, status: 'applied', at: appliedAt },
            { id: crypto.randomUUID(), jobId: id, status, at: now },
          ]);
        } else {
          await tx.insert(statusEvents).values({
            id: crypto.randomUUID(), jobId: id, status, at: appliedAt ?? now,
          });
        }
        if (parsed.withStatus && row.statusGiven) withStatus++;
        inserted++;
      }
    });
  }

  return {
    added: inserted,
    rejected,
    duplicates,
    withStatus,
    saved: inserted - withStatus,
  };
}
