import { describe, expect, it } from 'vitest';
import { addJob, deleteJob, getJob, setStatus } from '@/lib/jobs';
import { analytics, defaultRange, rangeLabel, resolveRange, weekLabel, weekStarts } from '@/lib/analytics';
import * as schema from '@/lib/db/schema';
import { testDatabase } from './fixtures/database';

const queries: string[] = [];
const db = testDatabase(queries);

const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };
const add = async (company: string, appliedAt: Date | null, status: 'applied' | 'saved' = appliedAt ? 'applied' : 'saved') =>
  (await addJob(db, { ...blank, company, appliedAt }, status)).id;

describe('analytics range', () => {
  const now = new Date('2026-12-13T10:00:00Z');

  it('defaults to the twelve weeks ending today, Monday first', () => {
    expect(defaultRange(now)).toEqual({ from: '2026-09-21', to: '2026-12-13' });
  });

  it('accepts a valid range, clamps the future end and shortens a year-long range', () => {
    expect(resolveRange('2026-12-01', '2026-12-10', now)).toEqual({ from: '2026-12-01', to: '2026-12-10' });
    expect(resolveRange('2026-12-01', '2030-01-01', now)).toEqual({ from: '2026-12-01', to: '2026-12-13' });
    expect(resolveRange('2020-01-01', '2026-12-13', now)).toEqual({ from: '2025-12-12', to: '2026-12-13' });
  });

  it.each([
    ['a missing date', undefined, undefined],
    ['a day that does not exist', '2026-02-30', '2026-03-01'],
    ['a non-date', 'yesterday', '2026-12-13'],
    ['the dates reversed', '2026-12-10', '2026-12-01'],
  ])('falls back to the default for %s', (_, from, to) => {
    expect(resolveRange(from, to, now)).toEqual({ from: '2026-09-21', to: '2026-12-13' });
  });

  it('draws every week between the first and last, including empty ones', () => {
    expect(weekStarts({ from: '2026-11-25', to: '2026-12-13' })).toEqual([
      '2026-11-23', '2026-11-30', '2026-12-07',
    ]);
  });

  it('labels the range and a week without repeating the year', () => {
    expect(rangeLabel({ from: '2026-09-21', to: '2026-12-13' })).toBe('21 Sept – 13 Dec 2026');
    expect(rangeLabel({ from: '2026-12-23', to: '2027-01-05' })).toBe('23 Dec 2026 – 5 Jan 2027');
    expect(weekLabel('2026-12-07', 2026)).toBe('7 Dec');
    expect(weekLabel('2026-12-28', 2027)).toBe('28 Dec 2026');
  });
});

describe('analytics data', () => {
  it('buckets applications into local weeks within the chosen days', async () => {
    // 23:59 Sunday 6 Dec in Berlin, outside the range.
    await add('Sunday night', new Date('2026-12-06T22:59:59Z'));
    // 00:30 Monday 7 Dec in Berlin, on the range's first day.
    await add('Monday midnight', new Date('2026-12-06T23:30:00Z'));
    // 23:59 Sunday 20 Dec in Berlin, the last day of the range.
    await add('Last minute', new Date('2026-12-20T22:59:59Z'));
    // 00:30 Monday 21 Dec in Berlin, just after the range.
    await add('After the range', new Date('2026-12-20T23:30:00Z'));

    const result = await analytics(db, { from: '2026-12-07', to: '2026-12-20' });

    expect(result.weeks).toEqual([
      { week: '2026-12-07', count: 1 },
      { week: '2026-12-14', count: 1 },
    ]);
    expect(result.sent).toBe(2);
  });

  it('keeps local weeks across the autumn clock change', async () => {
    // Sunday 25 Oct 23:30 Berlin time, then Monday 26 Oct 00:30 after the clocks went back.
    await add('Sunday in CEST', new Date('2026-10-25T22:30:00Z'));
    await add('Monday in CET', new Date('2026-10-25T23:30:00Z'));

    const result = await analytics(db, { from: '2026-10-19', to: '2026-11-01' });

    expect(result.weeks).toEqual([
      { week: '2026-10-19', count: 1 },
      { week: '2026-10-26', count: 1 },
    ]);
  });

  it('counts each job once from its history, including jobs now rejected and deleted or unsent jobs not at all', async () => {
    // Interviewed, then rejected: still an interview and still heard back.
    const rejected = await add('Rejected later', new Date('2026-12-01T09:00:00Z'));
    await setStatus(db, rejected, 'interviewing', new Date('2026-12-03T09:00:00Z'));
    await setStatus(db, rejected, 'rejected', new Date('2026-12-10T09:00:00Z'));

    // Went straight to offer.
    const offer = await add('Offered', new Date('2026-12-02T09:00:00Z'));
    await setStatus(db, offer, 'offer', new Date('2026-12-08T09:00:00Z'));
    // A repeated event must not count the job twice.
    await db.insert(schema.statusEvents).values({ id: 'repeat-offer', jobId: offer, status: 'offer', at: new Date('2026-12-09T09:00:00Z') });

    // Sent, still waiting.
    await add('Silent', new Date('2026-12-04T09:00:00Z'));

    // Sent before the range, so it is not part of this range's cohort.
    const older = await add('Older interview', new Date('2026-11-01T09:00:00Z'));
    await setStatus(db, older, 'interviewing', new Date('2026-11-05T09:00:00Z'));

    const deleted = await add('Deleted', new Date('2026-12-05T09:00:00Z'));
    await deleteJob(db, deleted);
    await add('Unsent', null, 'saved');

    const result = await analytics(db, { from: '2026-12-01', to: '2026-12-31' });

    expect(result).toMatchObject({ sent: 3, heard: 2, interviewing: 2, offers: 1 });
  });

  it('drops a job moved back to unsent, as Today does', async () => {
    const id = await add('Sent then pulled', new Date('2026-12-02T09:00:00Z'));
    expect(await analytics(db, { from: '2026-12-01', to: '2026-12-31' })).toMatchObject({ sent: 1 });
    await setStatus(db, id, 'saved');
    expect((await getJob(db, id))!.job.appliedAt).toBeNull();
    expect(await analytics(db, { from: '2026-12-01', to: '2026-12-31' })).toMatchObject({ sent: 0, heard: 0 });
  });

  it('answers an empty range with zero weeks and no conversions', async () => {
    const result = await analytics(db, { from: '2026-12-07', to: '2026-12-20' });
    expect(result).toEqual({
      weeks: [{ week: '2026-12-07', count: 0 }, { week: '2026-12-14', count: 0 }],
      sent: 0, heard: 0, interviewing: 0, offers: 0,
    });
  });

  it('reads the page in two aggregate queries without job prose or email columns', async () => {
    const id = await add('Acme', new Date('2026-12-08T09:00:00Z'));
    await setStatus(db, id, 'interviewing', new Date('2026-12-09T09:00:00Z'));
    queries.length = 0;

    await analytics(db, { from: '2026-12-07', to: '2026-12-13' });

    expect(queries).toHaveLength(2);
    expect(queries.join('\n')).not.toMatch(/"(notes|url|location|excerpt|subject|revision|company|title)"/);
    expect(queries[0]).toMatch(/^select .*count\(\*\)/i);
    expect(queries[1]).toMatch(/^select .*count\(\*\)/i);
    // Conversions come from one grouped pass over the status history joined to the cohort,
    // not an EXISTS probe per job per conversion (13x slower on 20k seeded Postgres).
    const totals = queries.find((query) => query.includes('status_events'))!;
    expect(totals).toMatch(/left join \(select "job_id", bool_or\("status" in \(\$\d+(, \$\d+)*\)\) as "heard"/);
    expect(totals).toMatch(/group by "status_events"\."job_id"/);
    expect(totals).not.toMatch(/exists \(/i);
  });
});
