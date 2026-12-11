'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const keyOf = (scope: string) => `jobfill:fold:${scope}`;

function read(scope: string): string {
  try {
    return localStorage.getItem(keyOf(scope)) ?? '';
  } catch {
    return '';
  }
}

function parse(raw: string): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/**
 * Which sections of a page are open, kept in localStorage per scope. Until the saved choice is
 * read, and where storage is blocked, sections use the default they are asked about.
 */
export function useDisclosure(scope: string) {
  const raw = useSyncExternalStore(subscribe, () => read(scope), () => '');
  const saved = useMemo(() => parse(raw), [raw]);
  const isOpen = useCallback((id: string, fallback = true) => saved[id] ?? fallback, [saved]);
  const setMany = useCallback((ids: readonly string[], open: boolean) => {
    const next = { ...parse(read(scope)), ...Object.fromEntries(ids.map((id) => [id, open])) };
    try {
      localStorage.setItem(keyOf(scope), JSON.stringify(next));
    } catch {
      return;
    }
    for (const listener of listeners) listener();
  }, [scope]);
  const setOpen = useCallback((id: string, open: boolean) => setMany([id], open), [setMany]);
  return { isOpen, setOpen, setMany };
}
