import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addJob, deleteJob, getJob, setStatus } from '@/lib/jobs';
import {
  analytics, defaultRange, durationLabel, rangeLabel, resolveRange, stageDurations, stageSpans,
  weekJobs, weekLabel, weekStarts,
} from '@/lib/analytics';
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
      sent: 0, heard: 0, interviewing: 0, offers: 0, sources: [], stages: [],
    });
  });

  it('counts applications per source and the share that reached interviewing or later', async () => {
    const sourced = async (company: string, url: string, appliedAt: Date) =>
      (await addJob(db, { ...blank, company, url, appliedAt }, 'applied')).id;

    const interviewed = await sourced('LinkedIn interview', 'https://www.linkedin.com/jobs/view/1', new Date('2026-12-01T09:00:00Z'));
    await setStatus(db, interviewed, 'interviewing', new Date('2026-12-05T09:00:00Z'));
    const offered = await sourced('LinkedIn offer', 'https://www.linkedin.com/jobs/view/2', new Date('2026-12-02T09:00:00Z'));
    await setStatus(db, offered, 'offer', new Date('2026-12-06T09:00:00Z'));
    await sourced('LinkedIn silent', 'https://www.linkedin.com/jobs/view/3', new Date('2026-12-03T09:00:00Z'));
    // A second raw spelling of the same site must fold into its displayed label, not make a row.
    const variant = await sourced('LinkedIn variant', 'https://www.linkedin.com/jobs/view/5', new Date('2026-12-07T09:00:00Z'));
    await db.update(schema.jobs).set({ source: 'www.linkedin.com' }).where(eq(schema.jobs.id, variant));
    await sourced('StepStone silent', 'https://www.stepstone.de/jobs/1', new Date('2026-12-04T09:00:00Z'));
    // A rejection alone is not an interview.
    const rejected = await sourced('Direct rejected', '', new Date('2026-12-05T09:00:00Z'));
    await setStatus(db, rejected, 'rejected', new Date('2026-12-07T09:00:00Z'));
    // Deleted and unsent jobs stay out, as everywhere else in analytics.
    const deleted = await sourced('LinkedIn gone', 'https://www.linkedin.com/jobs/view/4', new Date('2026-12-06T09:00:00Z'));
    await deleteJob(db, deleted);
    await add('Unsent', null, 'saved');

    const result = await analytics(db, { from: '2026-12-01', to: '2026-12-31' });

    expect(result.sources).toEqual([
      { source: 'LinkedIn', sent: 4, interviewing: 2 },
      { source: '', sent: 1, interviewing: 0 },
      { source: 'StepStone', sent: 1, interviewing: 0 },
    ]);
  });

  it('averages completed stage spans across several status changes, never the running one', async () => {
    const first = await add('First', new Date('2026-12-01T09:00:00Z'));
    await setStatus(db, first, 'interviewing', new Date('2026-12-11T09:00:00Z'));
    await setStatus(db, first, 'offer', new Date('2026-12-15T09:00:00Z'));

    const second = await add('Second', new Date('2026-12-01T09:00:00Z'));
    await setStatus(db, second, 'rejected', new Date('2026-12-03T09:00:00Z'));

    // One status only: the stage is still running, so it contributes no span.
    await add('Running', new Date('2026-12-02T09:00:00Z'));

    const result = await analytics(db, { from: '2026-12-01', to: '2026-12-31' });

    expect(result.stages).toEqual([
      { status: 'applied', days: 6, spans: 2 },
      { status: 'interviewing', days: 4, spans: 1 },
    ]);
  });

  it('orders stages by the pipeline, not alphabetically', async () => {
    const id = (await addJob(db, {
      ...blank, company: 'Pipeline', appliedAt: null,
    }, 'saved', new Date('2026-12-01T09:00:00Z'))).id;
    await setStatus(db, id, 'applied', new Date('2026-12-02T09:00:00Z'));
    await setStatus(db, id, 'interviewing', new Date('2026-12-03T09:00:00Z'));

    const result = await analytics(db, { from: '2026-12-02', to: '2026-12-31' });
    expect(result.stages.map((stage) => stage.status)).toEqual(['saved', 'applied']);
  });

  it('derives one job’s stage durations from its timeline, averaging a repeated stage', () => {
    const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T09:00:00Z`);
    const events = [
      { id: 'a', status: 'applied' as const, at: at(1) },
      { id: 'b', status: 'interviewing' as const, at: at(6) },
      { id: 'c', status: 'applied' as const, at: at(11) },
      { id: 'd', status: 'offer' as const, at: at(14) },
    ];

    expect(stageSpans(events)).toEqual([
      { status: 'applied', from: at(1), to: at(6), days: 5 },
      { status: 'interviewing', from: at(6), to: at(11), days: 5 },
      { status: 'applied', from: at(11), to: at(14), days: 3 },
    ]);
    expect(stageDurations(events)).toEqual([
      { status: 'applied', days: 4, spans: 2 },
      { status: 'interviewing', days: 5, spans: 1 },
    ]);
    expect([durationLabel(0.25), durationLabel(1), durationLabel(1.44), durationLabel(12.6), durationLabel(23)])
      .toEqual(['6 hours', '1 day', '1.4 days', '13 days', '23 days']);
  });

  it('opens the exact jobs counted in one week, including range edges', async () => {
    const inWeek = await add('Monday', new Date('2026-12-07T09:00:00Z'));
    const sunday = await add('Sunday', new Date('2026-12-13T20:00:00Z'));
    const nextWeek = await add('Next Monday', new Date('2026-12-14T09:00:00Z'));
    const gone = await add('Gone', new Date('2026-12-08T09:00:00Z'));
    await deleteJob(db, gone);
    await add('Unsent', null, 'saved');

    const week = await weekJobs(db, { from: '2026-12-07', to: '2026-12-20' }, '2026-12-07');
    expect(week.map((job) => job.id)).toEqual([inWeek, sunday]);
    expect(week[0]).toMatchObject({ company: 'Monday', status: 'applied' });

    // A range that starts inside the week counts only its own days, like the bar does.
    const clipped = await weekJobs(db, { from: '2026-12-12', to: '2026-12-20' }, '2026-12-07');
    expect(clipped.map((job) => job.id)).toEqual([sunday]);
    expect(nextWeek).not.toBe(sunday);
  });

  it('reads the page in four aggregate queries without job prose or email columns', async () => {
    const id = await add('Acme', new Date('2026-12-08T09:00:00Z'));
    await setStatus(db, id, 'interviewing', new Date('2026-12-09T09:00:00Z'));
    queries.length = 0;

    await analytics(db, { from: '2026-12-07', to: '2026-12-13' });

    // Weeks, totals, sources and stages: each one aggregate pass over the range's cohort.
    expect(queries).toHaveLength(4);
    expect(queries.join('\n')).not.toMatch(/"(notes|url|location|excerpt|subject|revision|company|title)"/);
    expect(queries[0]).toMatch(/^select .*count\(\*\)/i);
    expect(queries[1]).toMatch(/^select .*count\(\*\)/i);
    // Conversions come from one grouped pass over the status history joined to the cohort,
    // not an EXISTS probe per job per conversion (13x slower on 20k seeded Postgres).
    const totals = queries[1];
    expect(totals).toMatch(/left join \(select "job_id", bool_or\("status" in \(\$\d+(, \$\d+)*\)\) as "heard"/);
    expect(totals).toMatch(/group by "status_events"\."job_id"/);
    expect(totals).not.toMatch(/exists \(/i);

    const sources = queries[2];
    expect(sources).toMatch(/^select btrim\("jobs"\."source"\), count\(\*\)::int/);
    expect(sources).toMatch(/group by 1 order by count\(\*\) desc, 1$/);

    const stages = queries[3];
    expect(stages).toMatch(/lead\("status_events"\."at"\) over/);
    expect(stages).toMatch(/avg\(extract\(epoch from "next_at" - "at"\)\)/);
    expect(stages).toMatch(/where "next_at" is not null/);
  });
});
