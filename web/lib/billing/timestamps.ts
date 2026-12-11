/**
 * Paddle timestamps carry microseconds (`2024-04-12T10:18:49.621022Z`), which `Date` truncates. Events that differ
 * only below the millisecond would then tie and fall back to the event id, so ordering would depend on id
 * order instead of time. Ordering therefore uses these fixed-width strings, where plain string comparison is
 * time order.
 */
export type Ts = string;

const ISO = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

/** `YYYY-MM-DDTHH:mm:ss.ffffffZ` in UTC, or null when `value` isn't an ISO 8601 timestamp with an offset. */
export function normalizeTimestamp(value: string): Ts | null {
  const match = ISO.exec(value);
  if (!match) return null;
  const whole = new Date(`${match[1]}${match[3]}`);
  if (Number.isNaN(whole.getTime())) return null;
  const fraction = (match[2] ?? '').padEnd(6, '0').slice(0, 6);
  return `${whole.toISOString().slice(0, 19)}.${fraction}Z`;
}

/** Millisecond-precision `Date` for a normalised timestamp, for arithmetic on access periods. */
export function tsToDate(ts: Ts): Date {
  return new Date(`${ts.slice(0, 23)}Z`);
}

/** Total order on (time, id): equal timestamps still have a winner, so replays stay no-ops. */
export function isNewer(at: Ts, id: string, thanAt: Ts, thanId: string): boolean {
  return at > thanAt || (at === thanAt && id > thanId);
}
