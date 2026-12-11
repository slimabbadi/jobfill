'use client';

import { useEffect, useRef } from 'react';
import { Icon } from '@shared-ui/icons';
import { useDisclosure } from '@/lib/use-disclosure';

/** A checkbox for picking a row. Shift-click picks the range from the last row picked. */
export function PickBox({ checked, partly, label, onPick }: {
  checked: boolean;
  /** Some, not all, of a group is picked. */
  partly?: boolean;
  label: string;
  onPick: (range: boolean) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = !!partly && !checked;
  }, [partly, checked]);
  return (
    // Shift-click would also select the text between the rows.
    <label className="pick-hit" onMouseDown={(event) => event.shiftKey && event.preventDefault()}>
      <input
        ref={box}
        type="checkbox"
        className="pick"
        checked={checked}
        aria-label={label}
        onChange={(event) => onPick((event.nativeEvent as MouseEvent).shiftKey === true)}
      />
    </label>
  );
}

/** Up while something is picked: what is picked, what can be done to it, and a way out. */
export function SelectionBar({ label, count, total, note, onSelectAll, onClear, children }: {
  label: string;
  count: number;
  /** How many rows there are to pick from. */
  total: number;
  /** Something the owner should know before acting, such as rows an action will leave alone. */
  note?: string;
  onSelectAll: () => void;
  onClear: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="bulk-bar" role="region" aria-label={label}>
      <div className="bulk-info">
        <p className="bulk-count" aria-live="polite">{count} selected</p>
        {note && <p className="bulk-note">{note}</p>}
      </div>
      <div className="bulk-actions">{children}</div>
      <div className="bulk-end">
        {count < total && <button type="button" className="btn quiet" onClick={onSelectAll}>Select all {total}</button>}
        <button type="button" className="btn quiet" onClick={onClear}>Clear <kbd>Esc</kbd></button>
      </div>
    </div>
  );
}

/** A section of a page that folds away. Whether it is open is remembered in this browser. */
export function Fold({ scope, id, title, count, hint, tools, children }: {
  scope: string;
  id: string;
  title: string;
  count: number;
  hint?: string;
  /** Controls that stay visible when the section is folded. */
  tools?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { isOpen, setOpen } = useDisclosure(scope);
  const open = isOpen(id);

  // A link to the section, such as a stat on Today, opens it.
  const opened = useRef(open);
  opened.current = open;
  useEffect(() => {
    const show = () => {
      if (location.hash === `#${id}` && !opened.current) setOpen(id, true);
    };
    show();
    window.addEventListener('hashchange', show);
    return () => window.removeEventListener('hashchange', show);
  }, [id, setOpen]);

  return (
    <section id={id} aria-labelledby={`${id}-h`}>
      <div className="group-head">
        <h3 id={`${id}-h`} className="group">
          <button type="button" className="fold" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen(id, !open)}>
            <Icon name="chevron" />
            {title} <span className="count">{count}</span>
          </button>
        </h3>
        {open && tools}
        {hint && open && <p className="hint">{hint}</p>}
      </div>
      <div id={`${id}-body`} className="fold-body" hidden={!open}>{children}</div>
    </section>
  );
}

/** Folds or unfolds every section of a page at once. */
export function FoldAll({ scope, ids }: { scope: string; ids: readonly string[] }) {
  const { isOpen, setMany } = useDisclosure(scope);
  const allFolded = ids.every((id) => !isOpen(id));
  return (
    <button type="button" className="btn quiet" onClick={() => setMany(ids, allFolded)}>
      {allFolded ? 'Expand all' : 'Collapse all'}
    </button>
  );
}
