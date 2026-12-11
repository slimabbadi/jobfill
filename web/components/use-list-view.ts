'use client';

import { useSearchParams } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { readListView, writeListView } from '@shared/list-view';
import type { UpdateView } from '@shared-ui/ListControls';

const VIEW_CHANGED = 'jobfill:list-view';

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener(VIEW_CHANGED, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(VIEW_CHANGED, listener);
  };
}

const currentQuery = () => location.search.slice(1);

export function useListView(prefix = '') {
  const params = useSearchParams();
  const query = useSyncExternalStore(subscribe, currentQuery, () => params.toString());
  const view = readListView(new URLSearchParams(query), prefix);
  const update: UpdateView = (patch) => {
    const url = new URL(location.href);
    const before = url.search;
    writeListView(url.searchParams, { ...readListView(url.searchParams, prefix), ...patch }, prefix);
    if (url.search !== before) {
      window.history.pushState(null, '', url);
      window.dispatchEvent(new Event(VIEW_CHANGED));
    }
  };
  return { view, update };
}
