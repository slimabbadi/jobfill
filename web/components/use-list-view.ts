'use client';

import { useSearchParams } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { readListView, writeListView } from '@shared/list-view';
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
