/**
 * How the "Waiting to hear" lines are drawn. The longest wait among the rows on screen fills the track,
 * so the picture stays readable whether the list holds 3-day waits or 90-day ones.
 */
export interface WaitScale {
  /** The widest wait among the rows given, in days. 0 when everyone applied today. */
  longest: number;
  /** Where the follow-up threshold sits along the track, as a percentage, or null when it would be off the track or at its end. */
  tick: number | null;
  /** The fill width for a wait of this many days, as a percentage (0 for a wait of 0 days). */
  fill: (days: number) => number;
}

export function waitScale(days: readonly number[], threshold: number): WaitScale {
  const longest = Math.max(0, ...days);
  return {
    longest,
    // At or past the threshold the tick would sit on the edge of the track or beyond it, so it says nothing.
    tick: longest > threshold ? (threshold / longest) * 100 : null,
    fill: (value) => (longest > 0 && value > 0 ? Math.min(100, (value / longest) * 100) : 0),
  };
}
