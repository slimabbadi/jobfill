'use client';

import { useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { emptyTrashAction, purgeTrashAction, restoreTrashAction } from '@/lib/actions';

export interface TrashRow {
  id: string;
  name: string;
  company: string;
  title: string;
  status: Status;
  /** The day it was deleted, already worded. */
  when: string;
}

/**
 * Trashed jobs, each one restorable until the owner deletes it for good. Restoring puts the job
 * back where it was; a job with the same posting or company and role added since keeps its place
 * and this one stays in Trash.
 */
export function Trash({ rows }: { rows: TrashRow[] }) {
  const [busy, start] = useTransition();
  const [message, setMessage] = useState<{ text: string; failed?: boolean } | null>(null);

  const restore = (row: TrashRow) => start(async () => {
    setMessage(null);
    try {
      const back = await restoreTrashAction(row.id);
      setMessage(back
        ? { text: `${row.company || row.title || 'Job'} is back on the board.` }
        : { text: `${row.company || 'That job'} stayed in Trash: a job with the same posting or company and role is back already.`, failed: true });
    } catch {
      setMessage({ text: 'That job wasn’t brought back. Check your connection and try again.', failed: true });
    }
  });

  const purge = (row: TrashRow) => {
    if (!confirm(`Delete ${row.company || row.title || 'this job'} for good? Its history, notes and schedule go too.`)) return;
    start(async () => {
      setMessage(null);
      try {
        const gone = await purgeTrashAction(row.id);
        setMessage(gone ? { text: `${row.company || 'That job'} is deleted for good.` } : { text: 'That job is no longer in Trash.', failed: true });
      } catch {
        setMessage({ text: 'That job wasn’t deleted. Check your connection and try again.', failed: true });
      }
    });
  };

  const empty = () => {
    if (!confirm(`Delete all ${rows.length} ${rows.length === 1 ? 'job' : 'jobs'} in Trash for good? Their history, notes and schedule go too.`)) return;
    start(async () => {
      setMessage(null);
      try {
        const purged = await emptyTrashAction();
        setMessage({ text: `${purged} ${purged === 1 ? 'job' : 'jobs'} deleted for good.` });
      } catch {
        setMessage({ text: 'Trash wasn’t emptied. Check your connection and try again.', failed: true });
      }
    });
  };

  return (
    <>
      {message && <p className={message.failed ? 'problem' : 'hint'} role="status">{message.text}</p>}
      <div className="row">
        <button type="button" className="btn danger" disabled={busy} onClick={empty}>Empty Trash</button>
      </div>
      <div className="replies" aria-busy={busy || undefined}>
        {rows.map((row) => (
          <section className="reply" key={row.id} aria-label={row.name}>
            <header>
              <h2 className="subject">{row.company || 'Unknown company'}</h2>
              <span className="when">Deleted {row.when}</span>
            </header>
            {row.title && <p>{row.title}</p>}
            <p className="hint">Was {STATUS_LABEL[row.status]}.</p>
            <div className="row">
              <button type="button" className="btn" disabled={busy} onClick={() => restore(row)}>Restore</button>
              <button type="button" className="btn danger" disabled={busy} onClick={() => purge(row)}>Delete forever</button>
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
