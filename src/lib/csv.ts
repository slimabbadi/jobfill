import type { Application } from './types';
import { STATUS_LABEL } from './types';

// Excel, Sheets and LibreOffice run a cell that starts with one of these as a formula.
const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(v: unknown): string {
  const text = v == null ? '' : String(v);
  const s = FORMULA_START.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const day = (t?: number) => (t ? new Date(t).toISOString().slice(0, 10) : '');

export function applicationsCsv(apps: Application[]): string {
  const header = ['Company', 'Title', 'Location', 'Status', 'Applied', 'Added', 'Source', 'URL', 'Notes'];
  const rows = apps.map((a) => [
    a.company,
    a.title,
    a.location,
    STATUS_LABEL[a.status],
    day(a.appliedAt),
    day(a.createdAt),
    a.source,
    a.url,
    a.notes,
  ]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}
