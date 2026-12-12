'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { hasViewParams, loadSessionView, readListView, saveSessionView, writeListView } from '@shared/list-view';
import type { UpdateView } from '@shared-ui/ListControls';

const VIEW_CHANGED = 'jobfill:list-view';
let pendingMutations = 0;

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener(VIEW_CHANGED, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(VIEW_CHANGED, listener);
  };
}

const currentQuery = () => location.search.slice(1);
const mutationPending = () => pendingMutations > 0;
const notify = () => window.dispatchEvent(new Event(VIEW_CHANGED));

// Next gives history updates priority over in-flight server actions.
export async function duringListMutation(task: () => Promise<void>): Promise<void> {
  if (++pendingMutations === 1) notify();
  try {
    await task();
  } finally {
    if (--pendingMutations === 0) notify();
  }
}

export function useListView(prefix = '') {
  const params = useSearchParams();
  const query = useSyncExternalStore(subscribe, currentQuery, () => params.toString());
  const busy = useSyncExternalStore(subscribe, mutationPending, () => false);
  const view = readListView(new URLSearchParams(query), prefix);
  const restored = useRef(false);

  // A search left earlier in this session comes back when the list opens without one of its own,
  // so a detour to a job does not lose it. Kept in session storage: closing the tab forgets it.
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    const url = new URL(location.href);
    if (hasViewParams(url.searchParams, prefix)) return;
    const saved = loadSessionView(window.sessionStorage, prefix);
    if (!saved) return;
    writeListView(url.searchParams, saved, prefix);
    window.history.replaceState(null, '', url);
    notify();
  }, [prefix]);

  const update: UpdateView = (patch) => {
    const url = new URL(location.href);
    const before = url.search;
    const next = { ...readListView(url.searchParams, prefix), ...patch };
    writeListView(url.searchParams, next, prefix);
    if (url.search !== before) {
      saveSessionView(window.sessionStorage, prefix, next);
      window.history.pushState(null, '', url);
      notify();
    }
  };
  return { view, update, busy };
}
