export interface RateLimiter {
  /** True when this key may go ahead; counts the attempt either way. */
  allow(key: string, now?: number): boolean;
  reset(): void;
  /** How many keys are held right now. */
  readonly size: number;
}

/**
 * A fixed window per key, kept in memory. It never holds more than `maxKeys` keys, so a flood of
 * different keys can't grow it: expired keys go first, then the oldest. One process only; that
 * matches the single web container.
 */
export function createRateLimiter(options: { limit: number; windowMs: number; maxKeys: number }): RateLimiter {
  const { limit, windowMs, maxKeys } = options;
  const windows = new Map<string, { count: number; resetAt: number }>();

  function makeRoom(now: number) {
    // Windows are added in time order, so the expired ones are all at the front.
    for (const [key, window] of windows) {
      if (window.resetAt > now) break;
      windows.delete(key);
    }
    while (windows.size >= maxKeys) windows.delete(windows.keys().next().value as string);
  }

  return {
    allow(key, now = Date.now()) {
      let window = windows.get(key);
      if (window && window.resetAt <= now) {
        windows.delete(key);
        window = undefined;
      }
      if (!window) {
        if (windows.size >= maxKeys) makeRoom(now);
        window = { count: 0, resetAt: now + windowMs };
        windows.set(key, window);
      }
      window.count += 1;
      return window.count <= limit;
    },
    reset: () => windows.clear(),
    get size() {
      return windows.size;
    },
  };
}
