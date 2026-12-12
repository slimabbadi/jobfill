import { describe, expect, it } from 'vitest';
import { applicationsCsv, documentFileName, downloadStoredDocuments, storedDocuments } from '../src/lib/csv';
import { DEFAULT_VIEW, filterItems } from '../src/lib/list-view';
import type { Application, Resume } from '../src/lib/types';

const app = (over: Partial<Application> = {}): Application => ({
  id: 'one',
  company: 'Acme',
  title: 'Engineer',
  location: 'Berlin',
  url: 'https://example.com/jobs/1',
  urlKey: 'example.com/jobs/1',
  source: 'LinkedIn',
  status: 'applied',
  appliedAt: Date.UTC(2026, 3, 2),
  createdAt: Date.UTC(2026, 3, 1),
  updatedAt: Date.UTC(2026, 3, 2),
  notes: '',
  history: [],
  ...over,
});

const csvRows = (csv: string) => csv.split('\r\n');

describe('application CSV export', () => {
  it('keeps a stable column order', () => {
    expect(csvRows(applicationsCsv([app()]))[0])
      .toBe('Company,Title,Location,Status,Applied,Added,Source,URL,Notes');
  });

  it('quotes separators and writes empty cells for a job with no optional fields', () => {
    const csv = applicationsCsv([app({
      company: 'Müller, GmbH',
      title: 'Staff "Platform" Engineer',
      location: '',
      source: '',
      url: '',
      notes: 'Line one\nLine two',
      status: 'saved',
      appliedAt: undefined,
      createdAt: Date.UTC(2026, 3, 1),
    })]);
    const [, row] = csvRows(csv);
    expect(row).toBe(
      '"Müller, GmbH","Staff ""Platform"" Engineer",,Saved,,2026-04-01,,,"Line one\nLine two"',
    );
  });

  it('stops a spreadsheet from running a formula', () => {
    const row = csvRows(applicationsCsv([app({ company: '=SUM(A1)', title: '-2+3', notes: '@name' })]))[1]!;
    expect(row.startsWith("'=SUM(A1),'-2+3,Berlin,Applied")).toBe(true);
    expect(row.endsWith(",'@name")).toBe(true);
  });

  it('exports exactly the rows left by the active filter', () => {
    const rows = [
      app({ id: 'offer-acme', company: 'Acme', status: 'offer' }),
      app({ id: 'applied-acme', company: 'Acme', status: 'applied' }),
      app({ id: 'offer-beta', company: 'Beta', status: 'offer' }),
    ];
    const filtered = filterItems(rows, { ...DEFAULT_VIEW, company: 'Acme', statuses: ['offer'] });
    const lines = csvRows(applicationsCsv(filtered));
    expect(filtered.map((row) => row.id)).toEqual(['offer-acme']);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('Acme');
    expect(lines[1]).toContain('Offer');
    expect(lines.join('\n')).not.toContain('Beta');
  });
});

describe('stored document downloads', () => {
  const resume: Resume = { name: 'cv.pdf', type: 'application/pdf', size: 2048, dataUrl: 'data:application/pdf;base64,AA==' };
  const coverLetter: Resume = { name: 'letter.pdf', type: 'application/pdf', size: 1024, dataUrl: 'data:application/pdf;base64,BB==' };

  it('lists only the documents that exist, in display order', () => {
    expect(storedDocuments({ resume: null, coverLetter: null })).toEqual([]);
    expect(storedDocuments({ resume, coverLetter: null }).map(({ label, file }) => [label, file.name]))
      .toEqual([['Resume', 'cv.pdf']]);
    expect(storedDocuments({ resume: null, coverLetter }).map(({ label }) => label)).toEqual(['Cover letter']);
    expect(storedDocuments({ resume, coverLetter }).map(({ label }) => label)).toEqual(['Resume', 'Cover letter']);
  });

  it('keeps a single safe file name', () => {
    expect(documentFileName('cv.pdf')).toBe('cv.pdf');
    expect(documentFileName('C:\\Users\\me\\cv.pdf')).toBe('cv.pdf');
    expect(documentFileName('../../etc/passwd')).toBe('passwd');
    expect(documentFileName('job:letter?.pdf')).toBe('job-letter-.pdf');
    expect(documentFileName('   ')).toBe('document');
    expect(documentFileName('..')).toBe('document');
    expect(documentFileName('', 'resume')).toBe('resume');
  });

  it('starts each download in turn and keeps going after one fails', async () => {
    const started: string[] = [];
    const save = async (file: Resume) => {
      if (file.name === 'blocked.pdf') throw new Error('download blocked');
      started.push(file.name);
    };
    const blocked: Resume = { ...coverLetter, name: 'blocked.pdf' };
    const all = [{ label: 'Resume', file: resume }, { label: 'Cover letter', file: blocked }];
    await expect(downloadStoredDocuments(all, save)).resolves.toBe(1);
    expect(started).toEqual(['cv.pdf']);
    await expect(downloadStoredDocuments([all[0]!], save)).resolves.toBe(1);
  });
});
