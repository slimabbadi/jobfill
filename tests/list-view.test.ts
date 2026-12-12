import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VIEW, describeFilters, filterItems, hasViewParams, lastActivityAt, loadSessionView, matchesText,
  readListView, safePostingUrl, saveSessionView, sortItems, viewStorageKey, writeListView,
} from '../src/lib/list-view';
import type { ListItem, ListView } from '../src/lib/list-view';

const instant = (text: string) => Date.parse(text);
const range = (date: ListView['date']) => ({ ...DEFAULT_VIEW, date });

describe('job and mail list views', () => {
  it('finds normalized text across company, role, place, subjects and notes', () => {
    expect(matchesText('MÜLLER developer', 'Müller', 'Developer')).toBe(true);
    expect(matchesText('Bewerbung', undefined, 'Ihre Bewerbung')).toBe(true);
    expect(matchesText('pension', 'benefits', 'pension plan')).toBe(true);
    expect(matchesText(' ', 'any text')).toBe(true);
    expect(matchesText('no match', 'different text')).toBe(false);
  });

  it('combines search, source, company, status, date and flags and can return no rows', () => {
    const row = {
      company: 'Müller', title: 'Engineer', location: 'Berlin', status: 'interviewing', source: 'www.linkedin.com',
      appliedAt: instant('2026-03-30T08:00:00Z'), notes: 'remote on Fridays', subject: 'Initial conversation',
      hasReplies: true, disputed: true,
    } satisfies ListItem;
    const rows = [row, { ...row, hasReplies: false }, { ...row, company: 'Other' }, { ...row, status: 'offer' as const }];
    const view: ListView = {
      ...range({ preset: '7d' }), query: 'conversation', statuses: ['applied', 'interviewing'],
      source: 'LinkedIn', company: 'Mueller', flags: ['replies', 'disputed'],
    };
    const now = instant('2026-04-02T18:00:00Z');
    expect(filterItems(rows, view, { now })).toEqual([row]);
    expect(filterItems(rows, { ...view, query: 'on-site' }, { now })).toEqual([]);
    expect(filterItems([{ company: ' ' }, row], { ...DEFAULT_VIEW, flags: ['unnamed'] })).toEqual([{ company: ' ' }]);
  });

  it('uses Berlin calendar days across a month and a daylight-saving boundary', () => {
    // At 22:30 UTC it is already April 1 in Berlin. The clock advanced March 29.
    const options = { now: instant('2026-03-31T22:30:00Z'), timeZone: 'Europe/Berlin' };
    const jobs = [
      { id: 'apr1', appliedAt: instant('2026-03-31T22:00:00Z') },
      { id: 'mar31', appliedAt: instant('2026-03-31T21:59:59Z') },
      { id: 'mar26', appliedAt: instant('2026-03-25T23:00:00Z') },
      { id: 'mar25', appliedAt: instant('2026-03-25T22:59:59Z') },
      { id: 'mar3', appliedAt: instant('2026-03-02T23:00:00Z') },
      { id: 'mar2', appliedAt: instant('2026-03-01T23:00:00Z') },
      { id: 'mar1', appliedAt: instant('2026-03-01T22:59:59Z') },
      { id: 'unsent', appliedAt: null },
    ];
    const ids = (date: ListView['date'], opts = options) => filterItems(jobs, range(date), opts).map((job) => job.id);
    expect(ids({ preset: 'month' })).toEqual(['apr1']);
    expect(ids({ preset: 'month' }, { ...options, timeZone: 'UTC' })).toContain('mar31');
    expect(ids({ preset: '7d' })).toEqual(['apr1', 'mar31', 'mar26']);
    expect(ids({ preset: '30d' })).toEqual(['apr1', 'mar31', 'mar26', 'mar25', 'mar3']);
    expect(ids({ preset: 'quiet' })).toEqual(['mar1']);
    expect(ids({ preset: 'custom', from: '2026-03-26', to: '2026-03-31' })).toEqual(['mar31', 'mar26']);
    expect(ids({ preset: 'custom', from: '2026-04-03', to: '' })).toEqual([]);
  });

  it('uses the selected date field and keeps equal keys in their original order', () => {
    const now = instant('2026-04-06T09:00:00Z');
    const rows = [
      { id: 'a', company: 'Zebra', appliedAt: now, updatedAt: now - 1 },
      { id: 'b', company: 'Acme', appliedAt: null, updatedAt: now - 1, receivedAt: now },
      { id: 'c', company: 'Acme', appliedAt: now },
    ];
    const ids = (items: typeof rows) => items.map((row) => row.id);
    expect(ids(filterItems(rows, { ...range({ preset: '7d' }), dateField: 'received' }, { now }))).toEqual(['b']);
    expect(ids(sortItems(rows, 'company'))).toEqual(['b', 'c', 'a']);
    expect(ids(sortItems(rows, 'applied-oldest'))).toEqual(['a', 'c', 'b']);
    expect(ids(sortItems(rows, 'activity'))).toEqual(['a', 'b', 'c']);
    expect(ids(rows)).toEqual(['a', 'b', 'c']);
  });

  it('round-trips an independent URL scope and rejects invalid saved values', () => {
    const params = new URLSearchParams('other=value&status=irrelevant');
    const view: ListView = {
      ...range({ preset: 'custom', from: '2026-03-01', to: '2026-04-01' }), query: 'Müller', statuses: ['applied', 'offer'],
      dateField: 'activity', flags: ['replies'], sort: 'company', source: 'LinkedIn', company: 'Müller GmbH',
    };
    writeListView(params, view, 'jobs-');
    expect(readListView(params, 'jobs-')).toEqual(view);
    expect(params.get('other')).toBe('value');
    expect(readListView(params)).toEqual(DEFAULT_VIEW);
    expect(readListView(new URLSearchParams('status=wrong&sort=constructor&date=custom&from=2026-02-31&flag=bad'))).toEqual(range({
      preset: 'custom', from: '', to: '',
    }));
  });

  it('filters replies whose classification is still open', () => {
    const replies = [
      { subject: 'Offer', unsure: true, hasReplies: true },
      { subject: 'Confirmed', unsure: false, hasReplies: true },
      { subject: 'Plain', hasReplies: true },
    ];
    expect(filterItems(replies, { ...DEFAULT_VIEW, flags: ['unsure'] })).toEqual([replies[0]]);
    expect(filterItems(replies, DEFAULT_VIEW)).toEqual(replies);
  });

  it('keeps a search for the rest of the session and forgets it once cleared', () => {
    const stored = new Map<string, string>();
    const store = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    };
    const view: ListView = {
      ...DEFAULT_VIEW, query: 'Müller', statuses: ['applied'], flags: ['unsure'], dateField: 'received',
      date: { preset: '30d' }, sort: 'received',
    };

    // Nothing stored yet, so a fresh list stays as it is.
    expect(loadSessionView(store, 'replies-', 'replies-')).toBeNull();
    saveSessionView(store, 'replies-', view, 'replies-');
    expect(loadSessionView(store, 'replies-', 'replies-')).toEqual(view);
    // The key is scoped per list, and the URL can tell whether a page brought its own search.
    expect(stored.has(viewStorageKey('replies-'))).toBe(true);
    expect(loadSessionView(store, 'jobs-', 'jobs-')).toBeNull();
    expect(hasViewParams(new URLSearchParams('q=designer'), 'replies-')).toBe(false);
    expect(hasViewParams(new URLSearchParams('replies-q=designer'), 'replies-')).toBe(true);

    // Clearing the search stores nothing to restore, so a later visit really is clean.
    saveSessionView(store, 'replies-', DEFAULT_VIEW, 'replies-');
    expect(loadSessionView(store, 'replies-', 'replies-')).toBeNull();
    expect(stored.size).toBe(0);

    // A damaged or foreign value is ignored rather than drawn.
    stored.set(viewStorageKey(''), 'sort=constructor&status=wrong');
    expect(loadSessionView(store)).toBeNull();
    stored.set(viewStorageKey(''), 'q=engineer&sort=constructor');
    expect(loadSessionView(store)).toEqual({ ...DEFAULT_VIEW, query: 'engineer' });
  });

  it('keeps one saved search per list instance, so two job timelines do not share one', () => {
    const stored = new Map<string, string>();
    const store = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    };
    const search: ListView = { ...DEFAULT_VIEW, query: 'interview' };
    saveSessionView(store, 'history-job-a', search, 'history-');
    expect(loadSessionView(store, 'history-job-a', 'history-')).toEqual(search);
    // The other job's timeline is a different list, even though it shares the URL prefix.
    expect(loadSessionView(store, 'history-job-b', 'history-')).toBeNull();
  });

  it('finds a job by its posting URL as well as its text', () => {
    const row = {
      company: 'Acme', title: 'Engineer', url: 'https://boards.example.com/apply/42',
      notes: 'Remote on Fridays',
    } satisfies ListItem;
    expect(filterItems([row], { ...DEFAULT_VIEW, query: 'boards.example.com' })).toEqual([row]);
    expect(filterItems([row], { ...DEFAULT_VIEW, query: 'https://boards.example.com/apply/42' })).toEqual([row]);
    expect(filterItems([row], { ...DEFAULT_VIEW, query: 'apply 42' })).toEqual([row]);
    expect(filterItems([row], { ...DEFAULT_VIEW, query: 'jobs.example.com' })).toEqual([]);
  });

  it('reads last activity from the newest saved edit or status change', () => {
    expect(lastActivityAt({ updatedAt: 9, history: [{ at: 4 }, { at: 7 }] })).toBe(9);
    expect(lastActivityAt({ updatedAt: 4, history: [{ at: 9 }] })).toBe(9);
    expect(lastActivityAt({ history: [{ at: 5 }, { at: 9 }] })).toBe(9);
    expect(lastActivityAt({ updatedAt: 0 })).toBe(0);
    expect(lastActivityAt({})).toBeUndefined();
  });

  it('names the active filters for an export confirmation', () => {
    expect(describeFilters(DEFAULT_VIEW)).toBe('');
    expect(describeFilters({
      ...DEFAULT_VIEW, query: 'Müller', statuses: ['applied', 'offer'], source: 'LinkedIn',
      company: 'Müller GmbH', dateField: 'activity', date: { preset: '7d' }, flags: ['unnamed'],
    })).toBe('search “Müller”, status Applied or Offer, source LinkedIn, company Müller GmbH, last activity last 7 days, no company name');
    expect(describeFilters({
      ...DEFAULT_VIEW, date: { preset: 'custom', from: '', to: '2026-04-01' }, sort: 'company',
    })).toBe('applied date any start to 2026-04-01');
  });

  it('only offers http(s) posting links', () => {
    expect(safePostingUrl('https://example.com/job')).toBe('https://example.com/job');
    expect(safePostingUrl(' http://example.com/job ')).toBe('http://example.com/job');
    expect(safePostingUrl('javascript:alert(1)')).toBeNull();
    expect(safePostingUrl('data:text/html,hello')).toBeNull();
    expect(safePostingUrl('/relative/path')).toBeNull();
    expect(safePostingUrl('')).toBeNull();
    expect(safePostingUrl(undefined)).toBeNull();
  });
});
