import { useState } from 'react';
import { Icon } from '@shared-ui/icons';

const PREVIEW_LENGTH = 8;

export function useListExpansion() {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  return {
    limit: (id: string) => expanded.has(id) ? Infinity : PREVIEW_LENGTH,
    isExpanded: (id: string) => expanded.has(id),
    toggle: (id: string) => setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    }),
  };
}

export function ShowMore({ listId, total, expanded, onToggle }: {
  listId: string;
  total: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (total <= PREVIEW_LENGTH) return null;

  return (
    <button type="button" className="btn quiet list-more" aria-controls={listId} aria-expanded={expanded} onClick={onToggle}>
      <Icon name="chevron" />
      {expanded ? 'Show fewer' : `Show ${total - PREVIEW_LENGTH} more`}
    </button>
  );
}
