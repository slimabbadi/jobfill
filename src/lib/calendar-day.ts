/**
 * Calendar days like 2026-12-12 as plain dates, with no time zone and no environment, so browser code can use them.
 * A day is read at UTC noon and formatted in UTC, so it shows as itself in every zone. Formatting the same instant in
 * the owner's zone is wrong ahead of UTC: 12:00 UTC on 12 Dec is 01:00 on 13 Dec in Pacific/Auckland.
 * A moment to store comes from `dayMoment` in web/lib/dates.ts, not from here.
 */
export const calendarDay = (day: string): Date => new Date(`${day}T12:00:00Z`);

/** A calendar day as words, the day it names: formatCalendarDay('2026-12-12', { day: 'numeric', month: 'short' }) is "12 Dec". */
export function formatCalendarDay(day: string, options: Intl.DateTimeFormatOptions, locale = 'en-GB'): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(calendarDay(day));
}
