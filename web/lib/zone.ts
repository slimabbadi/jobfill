/**
 * Wall clock and instant, without a database or the owner's environment. The job page and the
 * `.ics` builder both need "14:30 in Europe/Berlin" as a real moment, in the browser too, so this
 * module takes the zone as an argument instead of reading `TIME_ZONE`.
 */
function wallParts(at: Date, zone: string): { day: string; time: string; second: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  return {
    day: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
    second: part('second'),
  };
}

/** The date and clock time a moment shows, in one zone. */
export function dayTimeIn(at: Date, zone: string): { day: string; time: string } {
  const { day, time } = wallParts(at, zone);
  return { day, time };
}

/** Minutes east of UTC at one moment, as that zone sees it. */
export function zoneOffsetMinutes(at: Date, zone: string): number {
  const { day, time, second } = wallParts(at, zone);
  return Math.round((Date.parse(`${day}T${time}:${second}Z`) - at.getTime()) / 60_000);
}

/**
 * The moment a stored day and wall-clock time name in one zone, or null when the clock skips that
 * time (the hour a zone jumps forward). Nothing is guessed: an impossible time is not scheduled.
 */
export function zonedMoment(day: string, time: string, zone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [year, month, date] = day.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const wall = Date.UTC(year, month - 1, date, hour, minute);
  // The offset at the guessed instant can differ across a daylight-saving change; one more pass
  // settles the answer, and the round trip below refuses a time that does not exist.
  const first = new Date(wall - zoneOffsetMinutes(new Date(wall), zone) * 60_000);
  const at = new Date(wall - zoneOffsetMinutes(first, zone) * 60_000);
  const shown = wallParts(at, zone);
  return shown.day === day && shown.time === time ? at : null;
}

/** A calendar day plus n days, counted in UTC so no time zone can shift it. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The two moments of a timed entry. Only an end clock time earlier than the start rolls to the
 * next morning, so 23:30 to 00:30 stays one event. An end equal to the start, or one the clock
 * skips on a daylight-saving night, is refused rather than made into a 24-hour event.
 */
export function timedEnd(day: string, start: string, end: string, zone: string): { start: Date; end: Date } | null {
  const from = zonedMoment(day, start, zone);
  if (!from) return null;
  // Equal clock times are a mistake to fix, not a day-long event.
  if (end === start) return null;
  if (end > start) {
    const to = zonedMoment(day, end, zone);
    return to && to > from ? { start: from, end: to } : null;
  }
  const to = zonedMoment(addDays(day, 1), end, zone);
  return to && to > from ? { start: from, end: to } : null;
}
