import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from './db';
import { jobs, statusEvents } from './db/schema';
import { dayOf, timeZone } from './dates';

const DAY = 86_400_000;
/** The longest range the page will draw, so an old bookmark cannot ask for years of buckets. */
const MAX_DAYS = 366;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** First and last calendar day of the range, both in the owner's time zone, as 2026-12-07. */
export interface AnalyticsRange {
  from: string;
  to: string;
}

export interface WeekPoint {
  /** Monday of the week, as 2026-12-07. */
  week: string;
  count: number;
}

export interface Analytics {
  weeks: WeekPoint[];
  /** Applications sent inside the range. The denominator for every conversion below. */
  sent: number;
  /** Jobs that ever reached interviewing, offer or rejected. */
  heard: number;
  /** Jobs that ever reached interviewing or offer. */
  interviewing: number;
  offers: number;
}

const dayNumber = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY);
const isoDay = (number: number) => new Date(number * DAY).toISOString().slice(0, 10);

/** The Monday of the week a calendar day falls in. Weeks are Monday to Sunday, as on Today. */
export const weekStart = (day: string) => isoDay(dayNumber(day) - ((dayNumber(day) + 3) % 7));

const isDay = (value: string | undefined): value is string => {
  if (!value || !ISO_DAY.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  // Date.parse rolls 2026-02-30 into March; a round trip catches that.
  return Number.isFinite(parsed) && isoDay(Math.floor(parsed / DAY)) === value;
};

/** Twelve full weeks, ending today. */
export function defaultRange(now = new Date()): AnalyticsRange {
  const today = dayOf(now);
  return { from: isoDay(dayNumber(weekStart(today)) - 11 * 7), to: today };
}

/**
 * Reads `from` and `to` from the URL. Anything unusable falls back to the default range rather than
 * drawing a half-valid chart; a future end date stops at today and a range longer than a year is
 * shortened to its last year.
 */
export function resolveRange(from?: string, to?: string, now = new Date()): AnalyticsRange {
  const fallback = defaultRange(now);
  if (!isDay(from) || !isDay(to) || from > to) return fallback;

  const today = dayOf(now);
  const to_ = to > today ? today : to;
  if (from > to_) return fallback;

  const from_ = dayNumber(to_) - dayNumber(from) > MAX_DAYS
    ? isoDay(dayNumber(to_) - MAX_DAYS)
    : from;
  return { from: from_, to: to_ };
}

/** Every Monday from the week of `from` to the week of `to`, including weeks with no applications. */
export function weekStarts({ from, to }: AnalyticsRange): string[] {
  const weeks: string[] = [];
  for (let week = dayNumber(weekStart(from)), last = dayNumber(weekStart(to)); week <= last; week += 7) {
    weeks.push(isoDay(week));
  }
  return weeks;
}

const shortDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const fullDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

const asUtc = (day: string) => new Date(`${day}T00:00:00Z`);

/** "21 Sept – 13 Dec 2026", with the year only where it is needed. */
export function rangeLabel({ from, to }: AnalyticsRange): string {
  const a = asUtc(from);
  const b = asUtc(to);
  if (from === to) return fullDay.format(a);
  return a.getUTCFullYear() === b.getUTCFullYear()
    ? `${shortDay.format(a)} – ${fullDay.format(b)}`
    : `${fullDay.format(a)} – ${fullDay.format(b)}`;
}

/** A week's label in the chart. The year appears only when the week is outside the end date's year. */
export function weekLabel(week: string, endYear: number): string {
  const date = asUtc(week);
  return date.getUTCFullYear() === endYear ? shortDay.format(date) : fullDay.format(date);
}

/**
 * Two aggregate reads: applications per local week, and how far the jobs sent in the range ever got.
 * Both leave out deleted jobs and jobs that were never sent (no `applied_at`). Conversions count a job
 * once, from its status history, so a job that is rejected today still counts as interviewed. The
 * history is aggregated in one grouped pass and joined to the cohort: on 20k seeded Postgres that
 * measured 12–16ms and 727 buffers where an EXISTS probe per conversion per job took 37–210ms and
 * 45k–196k (EXPLAIN ANALYZE, BUFFERS), with identical counts.
 */
export async function analytics(db: Db, range: AnalyticsRange, zone = timeZone): Promise<Analytics> {
  const start = sql`(${range.from}::date::timestamp at time zone ${zone})`;
  const end = sql`((${range.to}::date + 1)::timestamp at time zone ${zone})`;
  const cohort = and(
    isNull(jobs.deletedAt),
    isNotNull(jobs.appliedAt),
    sql`${jobs.appliedAt} >= ${start}`,
    sql`${jobs.appliedAt} < ${end}`,
  );
  const week = sql<string>`to_char(date_trunc('week', ${jobs.appliedAt} at time zone ${zone}), 'YYYY-MM-DD')`;
  const reached = (...statuses: string[]) =>
    sql<boolean>`bool_or(${statusEvents.status} in (${sql.join(statuses.map((status) => sql`${status}`), sql`, `)}))`;
  const history = db.select({
    jobId: statusEvents.jobId,
    heard: reached('interviewing', 'offer', 'rejected').as('heard'),
    interviewing: reached('interviewing', 'offer').as('interviewing'),
    offers: reached('offer').as('offers'),
  })
    .from(statusEvents)
    .groupBy(statusEvents.jobId)
    .as('history');

  const [rows, [totals]] = await Promise.all([
    db.select({ week, count: sql<number>`count(*)::int` })
      .from(jobs)
      .where(cohort)
      // By ordinal: repeating the expression would bind the time zone again and stop grouping.
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db.select({
      sent: sql<number>`count(*)::int`,
      heard: sql<number>`count(*) filter (where ${history.heard})::int`,
      interviewing: sql<number>`count(*) filter (where ${history.interviewing})::int`,
      offers: sql<number>`count(*) filter (where ${history.offers})::int`,
    })
      .from(jobs)
      .leftJoin(history, eq(history.jobId, jobs.id))
      .where(cohort),
  ]);

  const counts = new Map(rows.map((row) => [row.week, Number(row.count)]));
  return {
    weeks: weekStarts(range).map((week) => ({ week, count: counts.get(week) ?? 0 })),
    sent: Number(totals?.sent ?? 0),
    heard: Number(totals?.heard ?? 0),
    interviewing: Number(totals?.interviewing ?? 0),
    offers: Number(totals?.offers ?? 0),
  };
}
