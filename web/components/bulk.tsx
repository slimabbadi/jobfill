'use client';

import { useEffect, useRef } from 'react';
import { Icon } from '@shared-ui/icons';
import { useDisclosure } from '@/lib/use-disclosure';

export { PickBox, SelectionBar } from '@shared-ui/Bulk';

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
      <div className="group-head" data-tools={open && tools ? true : undefined}>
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
