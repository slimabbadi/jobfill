'use client';

import { useOptimistic, useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import { deleteJobAction, setStatusAction, undoStatusAction } from '@/lib/actions';

/** The latest change Undo takes back, and the status it puts back. */
interface Undo {
  from: Status;
  to: Status;
}

export function StatusPicker({ jobId, status, undo }: { jobId: string; status: Status; undo?: Undo }) {
  const [shown, show] = useOptimistic(status);
  const [failed, setFailed] = useState('');
  const [busy, start] = useTransition();
  const [reverting, revert] = useTransition();
  const pick = (next: Status) =>
    start(async () => {
      show(next);
      setFailed('');
      try {
        await setStatusAction(jobId, next);
      } catch {
        setFailed('The status didn’t save. Check your connection and try again.');
      }
    });
  const takeBack = () => {
    if (!undo) return;
    revert(async () => {
      setFailed('');
      try {
        const reverted = await undoStatusAction(jobId, undo.to);
        if (!reverted) setFailed('That change can’t be undone any more: the status has moved on since.');
      } catch {
        setFailed('That change wasn’t taken back. Check your connection and try again.');
      }
    });
  };
  return (
    <div className="status-block">
      <div className="picker" role="group" aria-label="Status">
        {STATUSES.map((s) => (
          <button key={s} type="button" className={`s-${s}`} aria-pressed={shown === s} onClick={() => pick(s)}>
            {STATUS_LABEL[s]}
          </button>
        ))}
      </div>
      {undo && shown === undo.to && (
        <p className="status-undo" role="note">
          <span>
            Moved to {STATUS_LABEL[undo.to]}.{' '}
            <button type="button" className="btn quiet" disabled={reverting || busy} onClick={takeBack}>
              {reverting ? 'Undoing…' : 'Undo'}
            </button>{' '}
            back to {STATUS_LABEL[undo.from]}.
          </span>
        </p>
      )}
      {failed && <p role="alert" className="problem">{failed}</p>}
    </div>
  );
}

export function DeleteJob({ jobId, name }: { jobId: string; name: string }) {
  const [busy, start] = useTransition();
  return (
    <button
      type="button"
      className="btn danger"
      disabled={busy}
      onClick={() => confirm(`Move ${name} to Trash? You can bring it back from Trash in Settings.`) && start(() => deleteJobAction(jobId))}
    >
      Move to Trash
    </button>
  );
}
