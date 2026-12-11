'use client';

import { useSyncExternalStore } from 'react';

/** Whether a CSS media query matches. False until the browser has said, so the first paint matches the server's. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', listener);
      return () => list.removeEventListener('change', listener);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
