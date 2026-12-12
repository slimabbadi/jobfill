import { norm } from './text';
import { STATUSES, STATUS_LABEL } from './types';
import type { Status } from './types';

export const DATE_FIELDS = { applied: 'Applied date', activity: 'Last activity', received: 'Received date' };
export const DATE_PRESETS = { '7d': 'Last 7 days', '30d': 'Last 30 days', month: 'This month', quiet: 'Older than 30 days', custom: 'Custom range' };
export const FLAGS = {
  replies: 'Has replies',
  disputed: 'Disputed by word matching',
  unsure: 'Unclear classification',
  unnamed: 'No company name',
};
export const SORTS = {
  applied: 'Newest applied', 'applied-oldest': 'Oldest applied', activity: 'Last activity',
  'activity-oldest': 'Oldest activity', received: 'Newest received', 'received-oldest': 'Oldest received',
  company: 'Company A–Z', title: 'Question A–Z', status: 'Status order',
};

type DateField = keyof typeof DATE_FIELDS;
type Flag = keyof typeof FLAGS;
type Sort = keyof typeof SORTS;
type DateRange =
  | { preset: Exclude<keyof typeof DATE_PRESETS, 'custom'> }
  | { preset: 'custom'; from: string; to: string };

export interface ListView {
  query: string;
  statuses: Status[];
  source: string;
  company: string;
  dateField: DateField | '';
  date: DateRange | null;
  flags: Flag[];
  sort: Sort | '';
}

export const DEFAULT_VIEW: ListView = {
  query: '', statuses: [], source: '', company: '', dateField: '', date: null, flags: [], sort: '',
};

export interface ListItem {
  company?: string;
  title?: string;
  location?: string;
  url?: string;
  source?: string;
  notes?: string;
  subject?: string;
  text?: string[];
  status?: Status;
  appliedAt?: number | null;
  updatedAt?: number;
  receivedAt?: number;
  hasReplies?: boolean;
  disputed?: boolean;
  /** A model read it with low confidence, so what it is stays open. */
  unsure?: boolean;
}

export const JOB_SORTS = ['applied', 'applied-oldest', 'activity', 'company', 'status'] satisfies Sort[];
export const MAIL_SORTS = ['received', 'received-oldest', 'company', 'status'] satisfies Sort[];
export const MAIL_STATUSES = ['applied', 'interviewing', 'offer', 'rejected'] satisfies Status[];

export function sourceLabel(source: string): string {
  const clean = source.trim();
  if (/^(?:.*\.)?linkedin(?:\.com)?$/i.test(clean)) return 'LinkedIn';
  if (/^(?:.*\.)?stepstone(?:\.(de|at|com))?$/i.test(clean)) return 'StepStone';
  if (/^email$/i.test(clean)) return 'Email';
  return clean;
}

export function matchesText(query: string, ...fields: (string | undefined)[]): boolean {
  const words = norm(query);
  return !words || norm(fields.join(' ')).includes(words);
}

const DAY = 86_400_000;
const day = (value: string) => Date.parse(value) / DAY;

function dateBounds(range: DateRange, dayOf: (value: number) => string, now: number): [number, number] {
  const today = dayOf(now);
  switch (range.preset) {
    case '7d': return [day(today) - 6, day(today)];
    case '30d': return [day(today) - 29, day(today)];
    case 'month': return [day(`${today.slice(0, 7)}-01`), day(today)];
    case 'quiet': return [-Infinity, day(today) - 31];
    case 'custom': return [range.from ? day(range.from) : -Infinity, range.to ? day(range.to) : Infinity];
  }
}

const dateKeys = { applied: 'appliedAt', activity: 'updatedAt', received: 'receivedAt' } as const;

export function filterItems<T extends ListItem>(
  rows: readonly T[], view: ListView,
  { now = Date.now(), timeZone = 'Europe/Berlin', dateField = 'applied' }: {
    now?: number; timeZone?: string; dateField?: DateField;
  } = {},
): T[] {
  const { query, statuses, source, company, date, flags } = view;
  const needle = norm(query);
  const dayOf = date ? new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format : null;
  const bounds = date && dayOf && dateBounds(date, dayOf, now);
  const key = dateKeys[view.dateField || dateField];
  return rows.filter((row) => {
    if (statuses.length && (!row.status || !statuses.includes(row.status))) return false;
    if (source && norm(sourceLabel(row.source ?? '')) !== norm(source)) return false;
    if (company && norm(row.company ?? '') !== norm(company)) return false;
    if (flags.includes('replies') && !row.hasReplies) return false;
    if (flags.includes('disputed') && !row.disputed) return false;
    if (flags.includes('unsure') && !row.unsure) return false;
    if (flags.includes('unnamed') && row.company?.trim()) return false;
    if (bounds && dayOf) {
      const value = row[key];
      if (value == null) return false;
      const number = day(dayOf(value));
      if (number < bounds[0] || number > bounds[1]) return false;
    }
    return !needle || matchesText(needle, row.company, row.title, row.location, row.url, row.subject, row.notes, row.source, ...(row.text ?? []));
  });
}

const alphabet = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

function compareDates(a: number | null | undefined, b: number | null | undefined, direction: number): number {
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  return (a - b) * direction;
}

export function sortItems<T extends ListItem>(rows: T[], sort: ListView['sort']): T[] {
  if (!sort) return rows;
  return [...rows].sort((a, b) => {
    switch (sort) {
      case 'applied': return compareDates(a.appliedAt, b.appliedAt, -1);
      case 'applied-oldest': return compareDates(a.appliedAt, b.appliedAt, 1);
      case 'activity': return compareDates(a.updatedAt, b.updatedAt, -1);
      case 'activity-oldest': return compareDates(a.updatedAt, b.updatedAt, 1);
      case 'received': return compareDates(a.receivedAt, b.receivedAt, -1);
      case 'received-oldest': return compareDates(a.receivedAt, b.receivedAt, 1);
      case 'company': return alphabet.compare(a.company || '\uffff', b.company || '\uffff');
      case 'title': return alphabet.compare(a.title ?? '', b.title ?? '');
      case 'status': return (a.status ? STATUSES.indexOf(a.status) : STATUSES.length) - (b.status ? STATUSES.indexOf(b.status) : STATUSES.length);
    }
  });
}

export function hasFilters(view: ListView): boolean {
  return !!(view.query || view.statuses.length || view.source || view.company || view.date || view.flags.length);
}

/**
 * Name the active filters for an export confirmation, e.g. `search “designer”, status Applied`.
 * Sort order is left out because it does not change which rows are exported.
 */
export function describeFilters(view: ListView): string {
  const parts: string[] = [];
  const query = view.query.trim();
  if (query) parts.push(`search “${query}”`);
  if (view.statuses.length) parts.push(`status ${view.statuses.map((status) => STATUS_LABEL[status]).join(' or ')}`);
  if (view.source) parts.push(`source ${view.source}`);
  if (view.company) parts.push(`company ${view.company}`);
  if (view.date) {
    const field = DATE_FIELDS[view.dateField || 'applied'].toLowerCase();
    const range = view.date.preset === 'custom'
      ? `${view.date.from || 'any start'} to ${view.date.to || 'any end'}`
      : DATE_PRESETS[view.date.preset].toLowerCase();
    parts.push(`${field} ${range}`);
  }
  for (const flag of view.flags) parts.push(FLAGS[flag].toLowerCase());
  return parts.join(', ');
}

/** A stored posting is only offered as a link when it opens an http(s) page. */
export function safePostingUrl(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export interface ActivityItem {
  updatedAt?: number;
  history?: readonly { at: number }[];
}

/**
 * The most recent local change to a job: a saved edit or a status change. The extension keeps no
 * email data, so replies recorded on a Jobfill server never appear here.
 */
export function lastActivityAt(job: ActivityItem): number | undefined {
  let latest = job.updatedAt;
  for (const change of job.history ?? []) {
    if (latest == null || change.at > latest) latest = change.at;
  }
  return latest;
}

const hasKey = <T extends object>(options: T, key: string): key is string & keyof T => Object.hasOwn(options, key);

function validDay(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value ? value : '';
}

const KEYS = ['q', 'status', 'source', 'company', 'dateBy', 'date', 'from', 'to', 'flag', 'sort'];

export function readListView(params: Pick<URLSearchParams, 'get' | 'getAll'>, prefix = ''): ListView {
  const one = (key: string) => params.get(prefix + key) ?? '';
  const many = (key: string) => params.getAll(prefix + key);
  const dateField = one('dateBy');
  const preset = one('date');
  const sort = one('sort');
  const statuses = many('status');
  const flags = many('flag');
  return {
    query: one('q'),
    statuses: STATUSES.filter((status) => statuses.includes(status)),
    source: one('source'),
    company: one('company'),
    dateField: hasKey(DATE_FIELDS, dateField) ? dateField : '',
    date: preset === 'custom' ? { preset, from: validDay(one('from')), to: validDay(one('to')) }
      : hasKey(DATE_PRESETS, preset) && preset !== 'custom' ? { preset } : null,
    flags: flags.filter((flag): flag is Flag => hasKey(FLAGS, flag)).filter((flag, i, all) => all.indexOf(flag) === i),
    sort: hasKey(SORTS, sort) ? sort : '',
  };
}

export function writeListView(params: URLSearchParams, view: ListView, prefix = ''): void {
  for (const key of KEYS) params.delete(prefix + key);
  const put = (key: string, value: string) => { if (value) params.append(prefix + key, value); };
  put('q', view.query);
  for (const status of view.statuses) put('status', status);
  put('source', view.source);
  put('company', view.company);
  put('dateBy', view.dateField);
  put('date', view.date?.preset ?? '');
  if (view.date?.preset === 'custom') {
    put('from', view.date.from);
    put('to', view.date.to);
  }
  for (const flag of view.flags) put('flag', flag);
  put('sort', view.sort);
}

/** Whether the address already carries this list's own search and filters. */
export function hasViewParams(params: Pick<URLSearchParams, 'has'>, prefix = ''): boolean {
  return KEYS.some((key) => params.has(prefix + key));
}

/** What one list needs from the browser's session storage. A fake stands in for it in tests. */
export interface ViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const viewStorageKey = (key = '') => `jobfill:view:${key}`;

/**
 * Keeps one list's search and filters for the rest of the browser session, so going to a job and
 * back does not throw the search away. `key` names the instance the owner sees — one timeline
 * per job, not one timeline for all of them — while `prefix` stays the URL scope. An empty view
 * forgets the stored one instead of restoring a search the owner cleared. Storage can be blocked
 * or full; failing there leaves the list alone.
 */
export function saveSessionView(store: ViewStorage, key: string, view: ListView, prefix = ''): void {
  const params = new URLSearchParams();
  writeListView(params, view, prefix);
  const saved = params.toString();
  try {
    if (saved) store.setItem(viewStorageKey(key), saved);
    else store.removeItem(viewStorageKey(key));
  } catch {
    // Private mode and full storage both refuse writes; the page still works without remembering.
  }
}

/** The view this list had earlier in the session, or null when it had none worth restoring. */
export function loadSessionView(store: ViewStorage, key = '', prefix = ''): ListView | null {
  try {
    const saved = store.getItem(viewStorageKey(key));
    if (!saved) return null;
    const view = readListView(new URLSearchParams(saved), prefix);
    return hasFilters(view) || view.sort ? view : null;
  } catch {
    return null;
  }
}
