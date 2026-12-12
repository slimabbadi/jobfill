import { useState } from 'react';
import type { Application, Status } from '@/lib/types';
import { STATUS_LABEL, STATUSES } from '@/lib/types';
import { addApplication, deleteApplication, id, updateApplication } from '@/lib/store';
import { SelectionBar } from '@/ui/Bulk';
import type { Selection } from '@/ui/useSelection';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface DashboardNotice {
  text: string;
  undo?: () => Promise<void>;
  failed?: boolean;
}

/**
 * What can be done to the jobs picked in the list. Each change goes through the same message as a
 * single edit, one job at a time, so it joins the sync queue like any other. The toast lives on the
 * Applications page, so one notice is up at a time.
 */
export function ApplicationsBulk({ apps, picks, total, onNotice }: {
  apps: Application[];
  picks: Selection;
  total: number;
  onNotice: (notice: DashboardNotice | null) => void;
}) {
  const [busy, setBusy] = useState(false);

  const picked = apps.filter((a) => picks.has(a.id));

  async function run(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } catch {
      onNotice({ text: 'That didn’t save. Check your browser and try again.', failed: true });
    } finally {
      setBusy(false);
    }
  }

  const move = (to: Status) => run(async () => {
    const moving = picked.filter((a) => a.status !== to);
    picks.clear();
    for (const a of moving) await updateApplication(a.id, { status: to });
    if (!moving.length) return onNotice({ text: `Nothing moved: they are already ${STATUS_LABEL[to].toLowerCase()}.` });
    onNotice({
      text: `${plural(moving.length, 'job')} moved to ${STATUS_LABEL[to]}.`,
      // Putting the date sent back too, so a job moved to Saved and back keeps it.
      undo: () => run(async () => {
        for (const a of moving) await updateApplication(a.id, { status: a.status, appliedAt: a.appliedAt });
        onNotice({ text: `Moved ${plural(moving.length, 'job')} back.` });
      }),
    });
  });

  const remove = () => run(async () => {
    if (!confirm(`Delete ${plural(picked.length, 'job')}? You can undo this right after.`)) return;
    const gone = picked;
    picks.clear();
    for (const a of gone) await deleteApplication(a.id);
    onNotice({
      text: `${plural(gone.length, 'job')} deleted.`,
      // A deleted job's id stays deleted on the server, so it comes back under a new one.
      undo: () => run(async () => {
        const now = Date.now();
        for (const a of gone) await addApplication({ ...a, id: id(), updatedAt: now });
        onNotice({ text: `Brought back ${plural(gone.length, 'job')}.` });
      }),
    });
  });

  return (
    <>
      {picks.count > 0 && (
        <SelectionBar label="Selected jobs" count={picks.count} total={total} onSelectAll={picks.selectAll} onClear={picks.clear}>
          <select aria-label="Move selected jobs to" value="" disabled={busy} onChange={(e) => void move(e.target.value as Status)}>
            <option value="" disabled>Move to…</option>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <button type="button" className="btn quiet danger" disabled={busy} onClick={() => void remove()}>Delete {picks.count}</button>
        </SelectionBar>
      )}
    </>
  );
}
