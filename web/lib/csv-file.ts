import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES, isSent } from '@shared/types';
import type { Arrangement } from '@shared/types';
import { norm, tagList } from '@shared/text';
import { urlKey } from '@shared/job';
import { INVISIBLE, stripInvisible } from './job-reference';

/** The columns a spreadsheet can fill. Any of them may be left unmapped except Company or Role. */
export const CSV_FIELDS = [
  { key: 'company', label: 'Company' },
  { key: 'title', label: 'Role' },
  { key: 'location', label: 'Location' },
  { key: 'status', label: 'Status' },
  { key: 'applied', label: 'Applied date' },
  { key: 'source', label: 'Source' },
  { key: 'url', label: 'Link' },
  { key: 'notes', label: 'Notes' },
  { key: 'salary', label: 'Salary' },
  { key: 'arrangement', label: 'Arrangement' },
  { key: 'tags', label: 'Tags' },
  { key: 'favourite', label: 'Favourite' },
] as const;

export type CsvField = (typeof CSV_FIELDS)[number]['key'];
/** Header index per field; missing means the file has no such column. */
export type CsvMapping = Partial<Record<CsvField, number>>;

export const MAX_CSV_ROWS = 5000;
/**
 * A file the browser accepts. The server action body is allowed 6 MB (web/next.config.ts):
 * the JSON body repeats the file's text with escaping, which can double it, so it needs headroom.
 */
export const MAX_CSV_BYTES = 2_000_000;
const MAX_HEADERS = 50;
const MAX_CELL = 20_000;

/** The reason a chosen file is refused before it is read, or null when it is within the limit. */
export function csvFileSizeError(size: number): string | null {
  if (size <= MAX_CSV_BYTES) return null;
  const mb = (size / 1_000_000).toFixed(1);
  return `That file is ${mb} MB. Choose a CSV up to 2 MB, or split it into smaller files.`;
}

export type CsvDelimiter = ',' | ';' | '\t';

/** One logical row and the physical line it starts on, so a rejected multi-line row is findable. */
export interface ParsedCsvRow {
  line: number;
  cells: string[];
}

export interface ParsedCsv {
  headers: string[];
  rows: ParsedCsvRow[];
  delimiter: CsvDelimiter;
  /** Set when the file ends inside a quoted cell. Nothing should be imported from it. */
  error?: string;
}

const DELIMITERS: CsvDelimiter[] = [',', ';', '\t'];

/** How many delimiters this candidate finds on the header line, ignoring quoted sections. */
function delimiterScore(text: string, delimiter: CsvDelimiter): number {
  let quoted = false;
  let cellStart = true;
  let score = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') i++;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"' && cellStart) {
      quoted = true;
      cellStart = false;
      continue;
    }
    if (char === '\n' || char === '\r') break;
    if (char === delimiter) {
      score++;
      cellStart = true;
      continue;
    }
    cellStart = false;
  }
  return score;
}

/** The header's delimiter: comma, semicolon or tab, whichever separates its cells most. */
export function detectDelimiter(text: string): CsvDelimiter {
  let best: CsvDelimiter = ',';
  let score = 0;
  for (const delimiter of DELIMITERS) {
    const found = delimiterScore(text, delimiter);
    if (found > score) {
      best = delimiter;
      score = found;
    }
  }
  return best;
}

/**
 * A quoted CSV whose cells may hold the delimiter, quotes and newlines, as spreadsheets write
 * them. A quote opens quoting only at the start of a cell; anywhere else it is literal text.
 * An unterminated quote is reported instead of importing half a file.
 */
export function parseCsv(text: string): ParsedCsv {
  const clean = text.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(clean);
  const records: ParsedCsvRow[] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let cellStart = true;
  let line = 1;
  let rowLine = 1;

  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    if (quoted) {
      if (char === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        cellStart = false;
      } else {
        if (char === '\n') line++;
        cell += char;
      }
      continue;
    }
    if (char === '"' && cellStart) {
      quoted = true;
      cellStart = false;
    } else if (char === delimiter) {
      row.push(cell);
      cell = '';
      cellStart = true;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((value) => value.trim())) records.push({ line: rowLine, cells: row });
      row = [];
      cell = '';
      cellStart = true;
      line++;
      rowLine = line;
    } else {
      cell += char;
      cellStart = false;
    }
  }
  row.push(cell);
  if (row.some((value) => value.trim())) records.push({ line: rowLine, cells: row });

  const [head, ...body] = records;
  const width = Math.max(head?.cells.length ?? 0, ...body.map((entry) => entry.cells.length), 0);
  return {
    headers: Array.from({ length: width }, (_, index) => (head?.cells[index] ?? '').trim()),
    rows: body.map((entry) => ({
      line: entry.line,
      cells: Array.from({ length: width }, (_, index) => entry.cells[index] ?? ''),
    })),
    delimiter,
    ...(quoted ? { error: 'The file ends inside a quoted cell. Close the quote and try again.' } : {}),
  };
}

const header = (value: string) => value
  .toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const SYNONYMS: Record<CsvField, string[]> = {
  company: ['company', 'employer', 'firm', 'organisation', 'organization', 'unternehmen', 'arbeitgeber', 'firma'],
  title: ['title', 'role', 'position', 'job title', 'job', 'stelle', 'stellenbezeichnung'],
  location: ['location', 'place', 'city', 'ort', 'standort'],
  status: ['status', 'stage', 'phase'],
  applied: ['applied', 'applied on', 'applied date', 'date applied', 'application date', 'bewerbungsdatum', 'beworben am'],
  source: ['source', 'via', 'platform', 'portal', 'site', 'quelle'],
  url: ['url', 'link', 'posting', 'posting url', 'job url', 'stellenanzeige'],
  notes: ['notes', 'note', 'comments', 'comment', 'kommentar', 'notizen'],
  salary: ['salary', 'pay', 'compensation', 'salary range', 'gehalt', 'vergutung'],
  arrangement: ['arrangement', 'work arrangement', 'workplace', 'work mode', 'remote', 'arbeitsmodell'],
  tags: ['tags', 'tag', 'labels', 'label', 'schlagwoerter'],
  favourite: ['favourite', 'favorite', 'starred', 'star', 'fav'],
};

/** What each column looks like it holds, so the mapping step starts useful. */
export function guessMapping(headers: string[]): CsvMapping {
  const mapping: CsvMapping = {};
  headers.forEach((value, index) => {
    const key = header(value);
    for (const field of CSV_FIELDS) {
      if (mapping[field.key] !== undefined) continue;
      if (SYNONYMS[field.key].includes(key)) {
        mapping[field.key] = index;
        return;
      }
    }
  });
  return mapping;
}

/** One validated spreadsheet row, ready to write. */
export interface CsvRow {
  /** The spreadsheet line, header excluded, for the report. */
  line: number;
  company: string;
  title: string;
  location: string;
  url: string;
  source: string;
  notes: string;
  salary: string;
  arrangement: Arrangement | null;
  tags: string[];
  favourite: boolean;
  status: Status;
  /** True when the file named a status; a blank cell means saved. */
  statusGiven: boolean;
  /** A calendar day in the owner's zone; the server turns it into a moment with dayMoment. */
  appliedDay: string | null;
}

export interface CsvRejection {
  line: number;
  reason: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: string) => {
  if (!ISO_DAY.test(value)) return false;
  const parsed = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
};

const statusByText = new Map<string, Status>(
  STATUSES.flatMap((status) => [[status, status], [STATUS_LABEL[status].toLowerCase(), status]] as [string, Status][]),
);

const ARRANGEMENT_WORDS: Record<string, Arrangement> = {
  'on-site': 'on-site', onsite: 'on-site', 'on site': 'on-site', office: 'on-site', vorort: 'on-site',
  hybrid: 'hybrid', remote: 'remote', 'fully remote': 'remote',
};

const YES = new Set(['true', 'yes', 'y', '1', 'ja', 'x']);
const NO = new Set(['false', 'no', 'n', '0', 'nein', '']);

/** Base its source on the posting's host when the file leaves Source blank, as Add job does. */
function sourceOf(value: string, url: string): string {
  if (value) return value.slice(0, 100);
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Checks every row before anything is written. A row with a reason is left out and reported; the
 * rest of the file still goes in, together, in one transaction.
 */
export function validateCsvRows(
  rows: ParsedCsvRow[],
  mapping: CsvMapping,
  now = new Date(),
  /** Today in the owner's time zone; passed in so this stays usable in the browser. */
  today = now.toISOString().slice(0, 10),
  /** A date is only needed when the owner keeps the file's status; otherwise the row is saved. */
  withStatus: boolean,
): { rows: CsvRow[]; rejected: CsvRejection[] } {
  const accepted: CsvRow[] = [];
  const rejected: CsvRejection[] = [];
  const cell = (row: ParsedCsvRow, field: CsvField) => {
    const index = mapping[field];
    return index === undefined ? '' : (row.cells[index] ?? '').trim();
  };
  /** Free text loses C0 controls, exactly as the form, MCP, sync and backups do. */
  const text = (row: ParsedCsvRow, field: CsvField) => stripInvisible(cell(row, field));

  rows.forEach((row) => {
    const line = row.line;
    const reject = (reason: string) => rejected.push({ line, reason });

    const company = text(row, 'company');
    const title = text(row, 'title');
    if (!company && !title) return reject('Needs a company or a role.');
    if (company.length > 200) return reject('Company is longer than 200 characters.');
    if (title.length > 300) return reject('Role is longer than 300 characters.');
    const location = text(row, 'location');
    if (location.length > 200) return reject('Location is longer than 200 characters.');

    const urlText = cell(row, 'url');
    if (INVISIBLE.test(urlText)) return reject('Link contains an invisible character.');
    let url = '';
    if (urlText) {
      try {
        const parsed = new URL(urlText);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return reject('Link is not an http(s) address.');
        url = parsed.href;
      } catch {
        return reject('Link is not an http(s) address.');
      }
    }

    // With the file's status discarded, a malformed status or date is discarded too instead of
    // rejecting the row the owner asked to import as Saved.
    const statusText = cell(row, 'status');
    const knownStatus = statusText ? statusByText.get(statusText.toLowerCase()) : undefined;
    if (withStatus && statusText && !knownStatus) return reject(`Unknown status “${statusText}”.`);
    const status = withStatus ? (knownStatus ?? 'saved') : 'saved';
    const statusGiven = !!knownStatus;

    const appliedText = withStatus ? cell(row, 'applied') : '';
    let appliedDay: string | null = null;
    if (appliedText) {
      if (!isDay(appliedText)) return reject('Applied date is not a day in YYYY-MM-DD form.');
      if (appliedText > today) return reject('Applied date is in the future.');
      appliedDay = appliedText;
    }
    if (withStatus && isSent(status) && !appliedDay) {
      return reject(`Status “${STATUS_LABEL[status]}” needs an applied date.`);
    }

    const arrangementText = cell(row, 'arrangement').toLowerCase();
    const arrangement = arrangementText ? ARRANGEMENT_WORDS[arrangementText] : null;
    if (arrangementText && !arrangement) {
      return reject(`Unknown arrangement “${cell(row, 'arrangement')}”. Use on-site, hybrid or remote.`);
    }

    const favouriteText = cell(row, 'favourite').toLowerCase();
    if (!YES.has(favouriteText) && !NO.has(favouriteText)) return reject('Favourite is not yes or no.');

    const notes = text(row, 'notes');
    if (notes.length > 20_000) return reject('Notes are longer than 20,000 characters.');
    const salary = text(row, 'salary');
    if (salary.length > 120) return reject('Salary is longer than 120 characters.');

    const tags = tagList(text(row, 'tags').replace(/[;|]/g, ','));
    if (tags.some((tag) => tag.length > 40)) return reject('A tag is longer than 40 characters.');
    if (tags.length > 20) return reject('More than 20 tags on one row.');

    accepted.push({
      line, company, title, location, url, source: sourceOf(text(row, 'source'), url), notes, salary,
      arrangement, tags, favourite: YES.has(favouriteText), status, statusGiven, appliedDay,
    });
  });
  return { rows: accepted, rejected };
}

/** A live job the import could collide with. Deterministic: a link, or the same company and role. */
export interface ExistingJob {
  company: string;
  title: string;
  urlKey: string;
}

export interface CsvPlan {
  insert: CsvRow[];
  rejected: CsvRejection[];
  /** Rows left alone because a job is already on the board, or repeated earlier in the file. */
  duplicates: CsvRejection[];
  statuses: { status: Status; count: number }[];
}

const identity = (company: string, title: string) =>
  company && title ? `${norm(company)}\n${norm(title)}` : '';

/**
 * Resolves duplicates the same way every time, without asking: an existing job by link or by
 * company and role is left untouched, and the first of two identical rows in the file wins.
 */
export function splitCsvDuplicates(
  rows: CsvRow[],
  existing: ExistingJob[],
): { insert: CsvRow[]; duplicates: CsvRejection[] } {
  const links = new Set(existing.map((job) => job.urlKey).filter(Boolean));
  const identities = new Set(existing.map((job) => identity(job.company, job.title)).filter(Boolean));
  const seenLinks = new Set<string>();
  const seenIdentities = new Set<string>();
  const insert: CsvRow[] = [];
  const duplicates: CsvRejection[] = [];

  for (const row of rows) {
    const link = row.url ? urlKey(row.url) : '';
    const key = identity(row.company, row.title);
    if ((link && links.has(link)) || (key && identities.has(key))) {
      duplicates.push({ line: row.line, reason: 'Already on your board, so it was left as it is.' });
      continue;
    }
    if ((link && seenLinks.has(link)) || (key && seenIdentities.has(key))) {
      duplicates.push({ line: row.line, reason: 'Repeated earlier in this file.' });
      continue;
    }
    if (link) seenLinks.add(link);
    if (key) seenIdentities.add(key);
    insert.push(row);
  }
  return { insert, duplicates };
}

export function planCsvImport(
  rows: ParsedCsvRow[],
  mapping: CsvMapping,
  existing: ExistingJob[],
  now = new Date(),
  today = now.toISOString().slice(0, 10),
  withStatus: boolean,
): CsvPlan {
  const { rows: valid, rejected } = validateCsvRows(rows, mapping, now, today, withStatus);
  const { insert, duplicates } = splitCsvDuplicates(valid, existing);

  const counts = new Map<Status, number>();
  for (const row of insert) {
    if (row.statusGiven) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  }
  return {
    insert,
    rejected,
    duplicates,
    statuses: [...counts].map(([status, count]) => ({ status, count })),
  };
}

export const csvImportInput = z.object({
  headers: z.array(z.string().max(200)).max(MAX_HEADERS),
  rows: z.array(z.object({
    line: z.int().min(1).max(10_000_000),
    cells: z.array(z.string().max(MAX_CELL)).max(MAX_HEADERS),
  })).max(MAX_CSV_ROWS),
  mapping: z.record(z.string(), z.number().int().min(0).max(MAX_HEADERS - 1).nullable()).default({}),
  withStatus: z.boolean().default(false),
});
export type CsvImportInput = z.input<typeof csvImportInput>;

export const mappingOf = (input: z.output<typeof csvImportInput>): CsvMapping => {
  const mapping: CsvMapping = {};
  for (const field of CSV_FIELDS) {
    const index = input.mapping[field.key];
    if (typeof index === 'number') mapping[field.key] = index;
  }
  return mapping;
};
