import { useEffect, useRef } from 'react';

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
