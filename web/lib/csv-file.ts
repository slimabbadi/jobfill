import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import type { Arrangement } from '@shared/types';
import { norm, tagList } from '@shared/text';
import { urlKey } from '@shared/job';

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
const MAX_HEADERS = 50;

/** A quoted CSV whose cells may hold commas, quotes and newlines, as spreadsheets write them. */
export function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    if (quoted) {
      if (char === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  const [headers = [], ...body] = rows;
  const width = Math.max(headers.length, ...body.map((line) => line.length), 0);
  return {
    headers: Array.from({ length: width }, (_, index) => (headers[index] ?? '').trim()),
    rows: body.map((line) => Array.from({ length: width }, (_, index) => line[index] ?? '')),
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
  appliedAt: Date | null;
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

const sent = (status: Status) => status !== 'saved' && status !== 'filled';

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
  rows: string[][],
  mapping: CsvMapping,
  now = new Date(),
  /** Today in the owner's time zone; passed in so this stays usable in the browser. */
  today = now.toISOString().slice(0, 10),
): { rows: CsvRow[]; rejected: CsvRejection[] } {
  const accepted: CsvRow[] = [];
  const rejected: CsvRejection[] = [];
  const cell = (row: string[], field: CsvField) => {
    const index = mapping[field];
    return index === undefined ? '' : (row[index] ?? '').trim();
  };

  rows.forEach((row, index) => {
    const line = index + 2;
    const reject = (reason: string) => rejected.push({ line, reason });

    const company = cell(row, 'company');
    const title = cell(row, 'title');
    if (!company && !title) return reject('Needs a company or a role.');
    if (company.length > 200) return reject('Company is longer than 200 characters.');
    if (title.length > 300) return reject('Role is longer than 300 characters.');
    const location = cell(row, 'location');
    if (location.length > 200) return reject('Location is longer than 200 characters.');

    const urlText = cell(row, 'url');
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

    const statusText = cell(row, 'status');
    const statusGiven = statusText !== '';
    const status = statusGiven ? statusByText.get(statusText.toLowerCase()) : 'saved';
    if (!status) return reject(`Unknown status “${statusText}”.`);

    const appliedText = cell(row, 'applied');
    let appliedAt: Date | null = null;
    if (appliedText) {
      if (!isDay(appliedText)) return reject('Applied date is not a day in YYYY-MM-DD form.');
      appliedAt = new Date(`${appliedText}T12:00:00Z`);
      if (appliedText > today) return reject('Applied date is in the future.');
    }
    if (sent(status) && !appliedAt) return reject(`Status “${STATUS_LABEL[status]}” needs an applied date.`);

    const arrangementText = cell(row, 'arrangement').toLowerCase();
    const arrangement = arrangementText ? ARRANGEMENT_WORDS[arrangementText] : null;
    if (arrangementText && !arrangement) {
      return reject(`Unknown arrangement “${cell(row, 'arrangement')}”. Use on-site, hybrid or remote.`);
    }

    const favouriteText = cell(row, 'favourite').toLowerCase();
    if (!YES.has(favouriteText) && !NO.has(favouriteText)) return reject('Favourite is not yes or no.');

    const notes = cell(row, 'notes');
    if (notes.length > 20_000) return reject('Notes are longer than 20,000 characters.');
    const salary = cell(row, 'salary');
    if (salary.length > 120) return reject('Salary is longer than 120 characters.');

    const tags = tagList(cell(row, 'tags').replace(/[;|]/g, ','));
    if (tags.some((tag) => tag.length > 40)) return reject('A tag is longer than 40 characters.');
    if (tags.length > 20) return reject('More than 20 tags on one row.');

    accepted.push({
      line, company, title, location, url, source: sourceOf(cell(row, 'source'), url), notes, salary,
      arrangement, tags, favourite: YES.has(favouriteText), status, statusGiven, appliedAt,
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
export function planCsvImport(
  rows: string[][],
  mapping: CsvMapping,
  existing: ExistingJob[],
  now = new Date(),
  today = now.toISOString().slice(0, 10),
): CsvPlan {
  const { rows: valid, rejected } = validateCsvRows(rows, mapping, now, today);
  const links = new Set(existing.map((job) => job.urlKey).filter(Boolean));
  const identities = new Set(existing.map((job) => identity(job.company, job.title)).filter(Boolean));
  const seenLinks = new Set<string>();
  const seenIdentities = new Set<string>();
  const insert: CsvRow[] = [];
  const duplicates: CsvRejection[] = [];

  for (const row of valid) {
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
  rows: z.array(z.array(z.string().max(40_000)).max(MAX_HEADERS)).max(MAX_CSV_ROWS),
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
