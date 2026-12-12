import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

const SELECTING = 'jobfill:selecting';

/** True where typing happens, so a shortcut must not take the key. */
export function isTyping(target: EventTarget | null, composing = false): boolean {
  if (composing) return true;
  return target instanceof HTMLElement && !!target.closest(
    'input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])',
  );
}

/**
 * Which rows of a list are picked. `order` is the list as drawn, filtered and sorted: only rows in it
 * can stay picked, so a search or a move that takes a row away also unpicks it. Picking in one list
 * unpicks in every other list on the page, so only one bulk bar is ever up.
 */
export function useSelection(scope: string, order: readonly string[]) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);

  const ids = useMemo(() => order.filter((id) => picked.has(id)), [order, picked]);
  useEffect(() => {
    if (ids.length !== picked.size) setPicked(new Set(ids));
  }, [ids, picked]);

  useEffect(() => {
    const another = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== scope) setPicked(new Set());
    };
    window.addEventListener(SELECTING, another);
    return () => window.removeEventListener(SELECTING, another);
  }, [scope]);
  const announce = useCallback(() => window.dispatchEvent(new CustomEvent(SELECTING, { detail: scope })), [scope]);

  /** Picks or unpicks one row. With `range`, picks every row from the last one touched to this one. */
  const toggle = useCallback((id: string, range = false) => {
    announce();
    // Read before the update runs: React runs it later, after the anchor has moved on.
    const from = anchor.current === null ? -1 : order.indexOf(anchor.current);
    setPicked((now) => {
      const next = new Set(now);
      const to = order.indexOf(id);
      if (range && from >= 0 && to >= 0) {
        for (const between of order.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(between);
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    anchor.current = id;
  }, [announce, order]);

  const set = useCallback((list: readonly string[]) => {
    if (list.length) announce();
    setPicked(new Set(list));
    anchor.current = null;
  }, [announce]);
  const clear = useCallback(() => set([]), [set]);
  const selectAll = useCallback(() => set(order), [set, order]);

  // Escape clears from anywhere on the page, except while typing.
  useEffect(() => {
    if (!ids.length) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !isTyping(event.target, event.isComposing)) clear();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [ids.length, clear]);

  /** For the list's container: Ctrl or Cmd+A picks every row, when focus is inside it and not typing. */
  const onKeyDown = useCallback((event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && !isTyping(event.target, event.nativeEvent.isComposing) && order.length) {
      event.preventDefault();
      event.stopPropagation();
      selectAll();
    }
  }, [order.length, selectAll]);

  return { ids, count: ids.length, has: (id: string) => ids.includes(id), toggle, set, clear, selectAll, onKeyDown };
}

export type Selection = ReturnType<typeof useSelection>;
