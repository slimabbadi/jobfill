const DAY = 86_400_000;
export const timeZone = process.env.TIME_ZONE || 'Europe/Berlin';

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Calendar day in the user's time zone, as 2026-12-11. The server itself runs in UTC. */
export const dayOf = (d: Date) => dayFormat.format(d);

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

export const shortDate = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(d);

const dayAndMonth = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' }).format(d);

export const longDate = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(d);

export const clockTime = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }).format(d);
