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

// Reading window.sessionStorage itself throws where storage is blocked, so the guard wraps the access.
function safeSessionStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

// Next gives history updates priority over in-flight server actions.
export async function duringListMutation(task: () => Promise<void>): Promise<void> {
  if (++pendingMutations === 1) notify();
  try {
    await task();
  } finally {
    if (--pendingMutations === 0) notify();
  }
}

/**
 * One list's view, kept in the URL. `prefix` scopes the URL params; `key` names this list for
 * session storage, so two lists of the same kind (each job's timeline) do not share a search.
 */
export function useListView(prefix = '', key = prefix) {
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
    const store = safeSessionStorage();
    if (!store) return;
    const url = new URL(location.href);
    // A link that brings its own search is remembered as it stands, so a detour does not lose it.
    if (hasViewParams(url.searchParams, prefix)) {
      saveSessionView(store, key, readListView(url.searchParams, prefix), prefix);
      return;
    }
    const saved = loadSessionView(store, key, prefix);
    if (!saved) return;
    writeListView(url.searchParams, saved, prefix);
    window.history.replaceState(null, '', url);
    notify();
  }, [key, prefix]);

  // Every change of the address is kept, including Back and Forward and a live refresh, because
  // the stored search must match what is on screen — a search undone with Back stays undone.
  useEffect(() => {
    const remember = () => {
      const store = safeSessionStorage();
      if (!store) return;
      saveSessionView(store, key, readListView(new URLSearchParams(location.search.slice(1)), prefix), prefix);
    };
    window.addEventListener('popstate', remember);
    window.addEventListener(VIEW_CHANGED, remember);
    return () => {
      window.removeEventListener('popstate', remember);
      window.removeEventListener(VIEW_CHANGED, remember);
    };
  }, [key, prefix]);

  const update: UpdateView = (patch) => {
    const url = new URL(location.href);
    const before = url.search;
    writeListView(url.searchParams, { ...readListView(url.searchParams, prefix), ...patch }, prefix);
    if (url.search !== before) {
      window.history.pushState(null, '', url);
      notify();
    }
  };
  return { view, update, busy };
}
