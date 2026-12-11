'use client';

import { useOptimistic, useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import { deleteJobAction, setStatusAction } from '@/lib/actions';

export function StatusPicker({ jobId, status }: { jobId: string; status: Status }) {
  const [shown, show] = useOptimistic(status);
  const [failed, setFailed] = useState(false);
  const [, start] = useTransition();
  const pick = (next: Status) =>
    start(async () => {
      show(next);
      setFailed(false);
      try {
        await setStatusAction(jobId, next);
      } catch {
        setFailed(true);
      }
    });
  return (
    <>
      <div className="picker" role="group" aria-label="Status">
        {STATUSES.map((s) => (
          <button key={s} type="button" className={shown === s ? `s-${s}` : undefined} aria-pressed={shown === s} onClick={() => pick(s)}>
            {STATUS_LABEL[s]}
          </button>
        ))}
      </div>
      {failed && <p role="alert" className="problem">The status didn’t save. Check your connection and try again.</p>}
    </>
  );
}

export function DeleteJob({ jobId, name }: { jobId: string; name: string }) {
  const [busy, start] = useTransition();
  return (
    <button
      type="button"
      className="btn danger"
      disabled={busy}
      onClick={() => confirm(`Delete ${name}? You can’t undo this.`) && start(() => deleteJobAction(jobId))}
    >
      Delete job
    </button>
  );
}
