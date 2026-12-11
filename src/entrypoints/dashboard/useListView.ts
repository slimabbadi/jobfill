import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { DEFAULT_VIEW, readListView, writeListView } from '@/lib/list-view';
import type { UpdateView } from '@/ui/ListControls';

export function useListView(list: 'applications' | 'answers') {
  const key = `list-view:${list}`;
  const current = useRef(DEFAULT_VIEW);
  const [view, setView] = useState(DEFAULT_VIEW);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const initial = current.current;
    void browser.storage.local.get(key).then((result) => {
      const raw: unknown = result[key];
      if (alive && current.current === initial && typeof raw === 'string') {
        current.current = readListView(new URLSearchParams(raw));
        setView(current.current);
      }
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [key]);

  const update: UpdateView = (patch) => {
    current.current = { ...current.current, ...patch };
    setView(current.current);
    const params = new URLSearchParams();
    writeListView(params, current.current);
    void browser.storage.local.set({ [key]: params.toString() }).then(() => setFailed(false), () => setFailed(true));
  };
  return { view, update, failed };
}
