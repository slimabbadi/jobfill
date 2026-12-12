const DAY = 86_400_000;
export const timeZone = process.env.TIME_ZONE || 'Europe/Berlin';

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Calendar day in the user's time zone, as 2026-12-11. The server itself runs in UTC. */
export const dayOf = (d: Date) => dayFormat.format(d);

const zoneClock = new Intl.DateTimeFormat('en-US', {
  timeZone,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Minutes east of UTC at one moment, as the owner's time zone sees it. */
function offsetMinutes(at: Date): number {
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(zoneClock.formatToParts(at).find((entry) => entry.type === type)?.value);
  const wall = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return Math.round((wall - at.getTime()) / 60_000);
}

/**
 * The moment a date-only day is stored as: noon in the owner's time zone, or now when that noon is
 * still ahead today. Noon stays clear of midnight on both sides of the day, and now keeps an
 * application added this morning from being dated later today by a far-east clock. Every date-only
 * input goes through here, and the stored value is an ordinary instant read back with `dayOf`.
 */
export function dayMoment(day: string, now = new Date()): Date {
  const [year, month, date] = day.split('-').map(Number);
  const wall = Date.UTC(year, month - 1, date, 12);
  const first = new Date(wall - offsetMinutes(new Date(wall)) * 60_000);
  // A daylight-saving change between the guess and the answer needs one more pass.
  const at = new Date(wall - offsetMinutes(first) * 60_000);
  const chosen = dayOf(at) === day ? at : first;
  return day === dayOf(now) && chosen > now ? now : chosen;
}

const dayNumber = (d: Date) => Math.round(Date.parse(dayOf(d)) / DAY);

export const daysSince = (d: Date, now = new Date()) => Math.max(0, dayNumber(now) - dayNumber(d));

/** Monday to Sunday. Day number 0 was a Thursday. */
export const isThisWeek = (d: Date, now = new Date()) =>
  Math.floor((dayNumber(d) + 3) / 7) === Math.floor((dayNumber(now) + 3) / 7);

const yearOf = (d: Date) => dayOf(d).slice(0, 4);

/** "Today", "3 days ago", then a date. The year is left off for dates in the current year, which keeps board cards narrow. */
export function ago(d: Date, now = new Date()): string {
  const days = daysSince(d, now);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 14) return `${days} days ago`;
  return yearOf(d) === yearOf(now) ? dayAndMonth(d) : shortDate(d);
}

/** `ago` for the middle of a sentence: "last yesterday" reads wrong, but "last 24 Nov" must keep its capital. */
export const agoInline = (d: Date, now = new Date()) => ago(d, now).replace(/^(Today|Yesterday)$/, (word) => word.toLowerCase());

/**
 * UTC noon of a stored calendar day, for day arithmetic and for formatting in UTC. It is not a moment to
 * store or to show in the owner's time zone: `dayMoment` is. Invalid text gives an Invalid Date, so a
 * round trip through `toISOString` tells a real day from 31 Nov.
 */
export const calendarDay = (day: string): Date => new Date(`${day}T12:00:00Z`);

/** A stored calendar day plus n days, still a calendar day. Counted in UTC, so no time zone can shift it. */
export const dayPlus = (day: string, n: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

const dayWords = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const dayWordsYear = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

/**
 * A stored calendar day, for the owner to read: "Today", "Tomorrow", "Mon 14 Dec", or how many
 * days it is overdue. Formatted in UTC so the day shows as itself wherever the server runs.
 */
export function dayLabel(day: string, now = new Date()): string {
  const today = dayOf(now);
  if (day === today) return 'Today';
  if (day > today) {
    if (day === dayPlus(today, 1)) return 'Tomorrow';
    return day.slice(0, 4) === today.slice(0, 4)
      ? dayWords.format(new Date(`${day}T12:00:00Z`))
      : dayWordsYear.format(new Date(`${day}T12:00:00Z`));
  }
  const over = (Date.parse(`${today}T12:00:00Z`) - Date.parse(`${day}T12:00:00Z`)) / DAY;
  return over === 1 ? 'Yesterday' : `${over} days overdue`;
}

export const shortDate = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(d);

const dayAndMonth = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' }).format(d);

export const longDate = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(d);

export const clockTime = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(d);
