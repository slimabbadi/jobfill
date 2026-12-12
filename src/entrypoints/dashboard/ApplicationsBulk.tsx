import { useEffect, useState } from 'react';
import type { Application, Status } from '@/lib/types';
import { STATUS_LABEL, STATUSES } from '@/lib/types';
import { launch } from '@/lib/tasks';
import { addApplication, deleteApplication, id, updateApplication } from '@/lib/store';
import { SelectionBar } from '@/ui/Bulk';
import type { Selection } from '@/ui/useSelection';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const SHOWN_FOR = 10_000;

/**
 * What can be done to the jobs picked in the list. Each change goes through the same message as a
 * single edit, one job at a time, so it joins the sync queue like any other.
 */
export function ApplicationsBulk({ apps, picks, total }: { apps: Application[]; picks: Selection; total: number }) {
  const [notice, setNotice] = useState<{ text: string; undo?: () => Promise<void> } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [notice]);

  const picked = apps.filter((a) => picks.has(a.id));

  async function run(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } catch (error) {
      // A partial run leaves some jobs changed; the list shows which, so only say the batch stopped.
      console.error('Jobfill: bulk change failed:', error);
      setNotice({ text: 'Couldn’t finish that change. Some jobs may not have been updated. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  const move = (to: Status) => run(async () => {
    const moving = picked.filter((a) => a.status !== to);
    picks.clear();
    for (const a of moving) await updateApplication(a.id, { status: to });
    if (!moving.length) return setNotice({ text: `Nothing moved: they are already ${STATUS_LABEL[to].toLowerCase()}.` });
    setNotice({
      text: `${plural(moving.length, 'job')} moved to ${STATUS_LABEL[to]}.`,
      // Putting the date sent back too, so a job moved to Saved and back keeps it.
      undo: async () => {
        for (const a of moving) await updateApplication(a.id, { status: a.status, appliedAt: a.appliedAt });
        setNotice({ text: `Moved ${plural(moving.length, 'job')} back.` });
      },
    });
  });

  const remove = () => run(async () => {
    if (!confirm(`Delete ${plural(picked.length, 'job')}? You can undo this right after.`)) return;
    const gone = picked;
    picks.clear();
    for (const a of gone) await deleteApplication(a.id);
    setNotice({
      text: `${plural(gone.length, 'job')} deleted.`,
      // A deleted job's id stays deleted on the server, so it comes back under a new one.
      undo: async () => {
        const now = Date.now();
        for (const a of gone) await addApplication({ ...a, id: id(), updatedAt: now });
        setNotice({ text: `Brought back ${plural(gone.length, 'job')}.` });
      },
    });
  });

  return (
    <>
      {picks.count > 0 && (
        <SelectionBar label="Selected jobs" count={picks.count} total={total} onSelectAll={picks.selectAll} onClear={picks.clear}>
          <select aria-label="Move selected jobs to" value="" disabled={busy} onChange={(e) => launch('moving jobs', () => move(e.target.value as Status))}>
            <option value="" disabled>Move to…</option>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <button type="button" className="btn quiet danger" disabled={busy} onClick={() => launch('deleting jobs', remove)}>Delete {picks.count}</button>
        </SelectionBar>
      )}
      <div role="status" className="toast-area">
        {notice && (
          <div className="toast">
            {notice.text}
            {notice.undo && (
              <button
                type="button"
                onClick={() => {
                  const undo = notice.undo;
                  setNotice(null);
                  launch('undoing the change', () => run(() => undo!()));
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
