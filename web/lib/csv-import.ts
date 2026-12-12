import { asc, isNull } from 'drizzle-orm';
import { isSent, type Status } from '@shared/types';
import { urlKey } from '@shared/job';
import type { Db } from './db';
import { jobs, statusEvents } from './db/schema';
import {
  csvImportInput, mappingOf, planCsvImport, splitCsvDuplicates, validateCsvRows,
  type CsvImportInput, type CsvRejection, type CsvRow, type ExistingJob,
} from './csv-file';
import { dayMoment, dayOf } from './dates';
import { writeJobs } from './jobs';

export * from './csv-file';

/** Postgres takes at most 65,535 bound parameters; 500 rows stay well inside that. */
const INSERT_CHUNK = 500;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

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
  const plan = planCsvImport(parsed.rows, mapping, await existingJobs(db), now, dayOf(now), parsed.withStatus);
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

interface Addition {
  id: string;
  row: CsvRow;
  status: Status;
  appliedAt: Date | null;
}

/**
 * Writes the valid, non-duplicate rows in one transaction, in batches so a long file does not hold
 * the write lock for one round trip per row. Nothing is written when there is nothing left, and a
 * failure rolls the whole file back rather than leaving half of it behind.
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
  const { rows: valid, rejected } = validateCsvRows(parsed.rows, mapping, now, dayOf(now), parsed.withStatus);
  let duplicates: CsvRejection[] = [];
  let inserted = 0;
  let withStatus = 0;

  if (valid.length) {
    await writeJobs(db, async (tx) => {
      // The rows were validated before the lock. Only the duplicate check needs the live rows,
      // so it runs here and the already-valid rows go in; nothing is validated a second time.
      const { insert, duplicates: found } = splitCsvDuplicates(valid, await existingJobs(tx));
      duplicates = found;
      const additions: Addition[] = insert.map((row) => {
        const status = parsed.withStatus ? row.status : 'saved';
        return {
          id: crypto.randomUUID(),
          row,
          status,
          // dayMoment is the same boundary the form uses, so an imported day keeps its own date.
          appliedAt: isSent(status) && row.appliedDay ? dayMoment(row.appliedDay, now) : null,
        };
      });

      for (const batch of chunks(additions, INSERT_CHUNK)) {
        await tx.insert(jobs).values(batch.map(({ id, row, status, appliedAt }) => ({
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
        })));
        // One event per imported row: the file's status on the day it was sent. No invented
        // intermediate "applied" event, so the import adds no completed stage span.
        await tx.insert(statusEvents).values(batch.map(({ id, status, appliedAt }) => ({
          id: crypto.randomUUID(), jobId: id, status, at: appliedAt ?? now,
        })));
      }
      for (const addition of additions) {
        if (parsed.withStatus && addition.row.statusGiven) withStatus++;
      }
      inserted = additions.length;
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
