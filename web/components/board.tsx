'use client';

import Link from 'next/link';
import { useMemo, useOptimistic, useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import { norm } from '@shared/text';
import { Icon } from '@shared-ui/icons';
import { PickBox, SelectionBar } from '@/components/bulk';
import { useNotice } from '@/components/notice';
import { addFoundAction, ignoreFoundAction, setStatusAction } from '@/lib/actions';
import type { AddedFound, MovedJob } from '@/lib/bulk';
import {
  bulkAddFoundAction, bulkDeleteJobsAction, bulkIgnoreEmailsAction, bulkMoveJobsAction, bulkRestoreIgnoredAction,
  bulkRestoreJobsAction, bulkRevertMovesAction, bulkUndoAddedFoundAction,
} from '@/lib/bulk-actions';
import { STAGES } from '@/lib/stages';
import { useDisclosure } from '@/lib/use-disclosure';
import { useMediaQuery } from '@/lib/use-media-query';
import { useSelection } from '@shared-ui/useSelection';

interface Card {
  id: string;
  company: string;
  title: string;
  location: string;
  status: Status;
  when: string;
}

/** A rejection found in the mail, for a company not on the board yet. */
interface FoundRejection {
  key: string;
  ids: string[];
  company: string;
  role: string;
  subject: string;
  when: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const FAILED = 'That didn’t save. Check your connection and try again.';

export function Board({ jobs, rejections }: { jobs: Card[]; rejections: FoundRejection[] }) {
  const [shown, move] = useOptimistic(jobs, (list, next: { ids: string[]; status: Status | 'deleted' }) =>
    next.status === 'deleted'
      ? list.filter((j) => !next.ids.includes(j.id))
      : list.map((j) => (next.ids.includes(j.id) ? { ...j, status: next.status as Status } : j)),
  );
  const [, start] = useTransition();
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState(1);
  const [over, setOver] = useState<number | null>(null);
  const show = useNotice();
  const folds = useDisclosure('board');
  const phone = useMediaQuery('(max-width: 760px)');

  function change(job: Card, status: Status, canUndo = true) {
    if (job.status === status) return;
    start(async () => {
      move({ ids: [job.id], status });
      try {
        await setStatusAction(job.id, status);
        show(
          `${job.company || 'Job'} moved to ${STATUS_LABEL[status]}.`,
          canUndo ? () => change({ ...job, status }, job.status, false) : undefined,
        );
      } catch {
        show(`${job.company || 'The job'} couldn’t be moved. Check your connection and try again.`);
      }
    });
  }

  const q = norm(query);
  const found = shown.filter((j) => !q || norm(`${j.company} ${j.title} ${j.location}`).includes(q));
  const withdrawn = found.filter((j) => j.status === 'withdrawn');
  const fromMail = rejections.filter((r) => !q || norm(`${r.company} ${r.role} ${r.subject}`).includes(q));

  // What can be picked is what is on screen: the search applies, and a phone shows one stage at a time.
  const jobOrder = useMemo(
    () => [...(phone ? [STAGES[stage]] : STAGES).flatMap((s) => found.filter((j) => s.statuses.includes(j.status))), ...withdrawn].map((j) => j.id),
    [found, withdrawn, phone, stage],
  );
  const mailOrder = useMemo(() => (phone && STAGES[stage].drop !== 'rejected' ? [] : fromMail.map((r) => r.key)), [fromMail, phone, stage]);
  const picks = useSelection('board-jobs', jobOrder);
  const mailPicks = useSelection('board-found', mailOrder);

  function moveSelected(to: Status) {
    const ids = picks.ids;
    start(async () => {
      move({ ids, status: to });
      try {
        const { moved } = await bulkMoveJobsAction(ids, to);
        picks.clear();
        if (!moved.length) return show(`Nothing moved: ${ids.length === 1 ? 'it is' : 'they are'} already in ${STATUS_LABEL[to]}, or deleted.`);
        const left = ids.length - moved.length;
        show(
          `${plural(moved.length, 'job')} moved to ${STATUS_LABEL[to]}.${left ? ` ${left} skipped.` : ''}`,
          () => undoMoves(moved),
        );
      } catch {
        show(FAILED);
      }
    });
  }

  function undoMoves(moved: MovedJob[]) {
    start(async () => {
      for (const from of new Set(moved.map((m) => m.from))) move({ ids: moved.filter((m) => m.from === from).map((m) => m.id), status: from });
      try {
        const { reverted } = await bulkRevertMovesAction(moved);
        show(reverted ? `Moved ${plural(reverted, 'job')} back.` : 'Nothing moved back: those jobs were moved again.');
      } catch {
        show(FAILED);
      }
    });
  }

  function deleteSelected() {
    const ids = picks.ids;
    if (!confirm(`Delete ${plural(ids.length, 'job')}? You can undo this right after.`)) return;
    start(async () => {
      move({ ids, status: 'deleted' });
      try {
        const { deleted } = await bulkDeleteJobsAction(ids);
        picks.clear();
        if (deleted.length) show(`${plural(deleted.length, 'job')} deleted.`, () => restoreDeleted(deleted));
      } catch {
        show(FAILED);
      }
    });
  }

  function restoreDeleted(ids: string[]) {
    start(async () => {
      try {
        const { restored } = await bulkRestoreJobsAction(ids);
        show(restored.length ? `Brought back ${plural(restored.length, 'job')}.` : 'Those jobs were added again, so nothing came back.');
      } catch {
        show(FAILED);
      }
    });
  }

  const pickedMail = fromMail.filter((r) => mailPicks.has(r.key));
  const namedMail = pickedMail.filter((r) => r.company);

  function addSelectedMail() {
    start(async () => {
      try {
        const { added } = await bulkAddFoundAction(namedMail.map((r) => ({ ids: r.ids, company: r.company, role: r.role })));
        mailPicks.clear();
        show(`${plural(added.length, 'application')} added to Rejected.`, added.length ? () => undoAdded(added) : undefined);
      } catch {
        show(FAILED);
      }
    });
  }

  function undoAdded(added: AddedFound[]) {
    start(async () => {
      try {
        const { restored } = await bulkUndoAddedFoundAction(added);
        show(`Took ${plural(restored, 'application')} off the board again.`);
      } catch {
        show(FAILED);
      }
    });
  }

  function ignoreSelectedMail() {
    const ids = pickedMail.flatMap((r) => r.ids);
    start(async () => {
      try {
        const { ignored } = await bulkIgnoreEmailsAction(ids, 'found');
        mailPicks.clear();
        show(`${plural(pickedMail.length, 'application')} ignored.`, ignored.length ? () => unignore(ignored) : undefined);
      } catch {
        show(FAILED);
      }
    });
  }

  function unignore(ids: string[]) {
    start(async () => {
      try {
        await bulkRestoreIgnoredAction(ids, 'found');
        show('Brought them back.');
      } catch {
        show(FAILED);
      }
    });
  }

  const folded = (label: string) => !folds.isOpen(label);
  const foldedAll = STAGES.every((s) => folded(s.label));
  const columns = STAGES.map((s) => (folded(s.label) ? '48px' : 'minmax(0, 1fr)')).join(' ');

  return (
    <>
      <div className="topbar">
        <h1 className="crumb">Jobs <span className="count">{shown.length}</span></h1>
        <div className="topbar-actions">
          <button type="button" className="btn quiet fold-wide" onClick={() => folds.setMany(STAGES.map((s) => s.label), foldedAll)}>
            {foldedAll ? 'Expand all' : 'Collapse all'}
          </button>
          <label className="search">
            <Icon name="search" />
            <input type="search" aria-label="Search jobs" placeholder="Search company, role or place" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      </div>

      <div className="content wide" data-selecting={picks.count + mailPicks.count > 0 || undefined} onKeyDown={picks.onKeyDown}>
        <div className="stage-tabs" role="group" aria-label="Stage">
          {STAGES.map((s, i) => (
            <button key={s.label} type="button" aria-pressed={stage === i} onClick={() => setStage(i)}>
              {s.label} <span className="count">{found.filter((j) => s.statuses.includes(j.status)).length + (s.drop === 'rejected' ? fromMail.length : 0)}</span>
            </button>
          ))}
        </div>

        <div className="board" style={{ '--cols': columns } as React.CSSProperties}>
          {STAGES.map((s, i) => {
            const cards = found.filter((j) => s.statuses.includes(j.status));
            const mail = s.drop === 'rejected' ? fromMail : [];
            const inColumn = cards.map((j) => j.id);
            const picked = inColumn.filter(picks.has).length;
            return (
              <section
                key={s.label}
                aria-label={s.label}
                data-current={stage === i || undefined}
                data-over={over === i || undefined}
                data-folded={folded(s.label) || undefined}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(i);
                }}
                onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const job = shown.find((j) => j.id === e.dataTransfer.getData('text/plain'));
                  if (!job || s.statuses.includes(job.status)) return;
                  // Dragging one of several picked cards takes them all.
                  if (picks.has(job.id) && picks.count > 1) moveSelected(s.drop);
                  else change(job, s.drop);
                }}
              >
                <div className="column-tools">
                  {cards.length > 1 && (
                    <PickBox
                      checked={picked === cards.length}
                      partly={picked > 0}
                      label={`Select all in ${s.label}`}
                      onPick={() => picks.set(picked === cards.length ? picks.ids.filter((id) => !inColumn.includes(id)) : [...new Set([...picks.ids, ...inColumn])])}
                    />
                  )}
                  <button type="button" className="col-fold" aria-expanded={!folded(s.label)} aria-label={`${s.label} column`} onClick={() => folds.setOpen(s.label, folded(s.label))}>
                    <Icon name="chevron" />
                  </button>
                </div>
                <h2 className={`column-head s-${s.drop}`}>{s.label} <span className="count">{cards.length + mail.length}</span></h2>
                {cards.length + mail.length === 0 && <p className="column-empty">{q ? 'No matches.' : s.empty}</p>}
                <ul>{cards.map((j) => <JobCard key={j.id} job={j} onChange={change} selected={picks.has(j.id)} onPick={picks.toggle} />)}</ul>
                {mail.length > 0 && (
                  <>
                    <p className="column-note">From your email, not on the board yet</p>
                    <ul>{mail.map((r) => <FoundCard key={r.key} rejection={r} selected={mailPicks.has(r.key)} onPick={mailPicks.toggle} />)}</ul>
                  </>
                )}
              </section>
            );
          })}
        </div>

        {withdrawn.length > 0 && (
          <details
            className="closed"
            open={q ? true : folds.isOpen('withdrawn', false)}
            onToggle={(e) => {
              // A search opens it without the owner choosing to.
              if (!q && e.currentTarget.open !== folds.isOpen('withdrawn', false)) folds.setOpen('withdrawn', e.currentTarget.open);
            }}
          >
            <summary><Icon name="chevron" />Withdrawn <span className="count">{withdrawn.length}</span></summary>
            <ul>{withdrawn.map((j) => <JobCard key={j.id} job={j} onChange={change} selected={picks.has(j.id)} onPick={picks.toggle} />)}</ul>
          </details>
        )}
      </div>

      {picks.count > 0 && (
        <SelectionBar label="Selected jobs" count={picks.count} total={jobOrder.length} onSelectAll={picks.selectAll} onClear={picks.clear}>
          <select aria-label="Move selected jobs to" value="" onChange={(e) => moveSelected(e.target.value as Status)}>
            <option value="" disabled>Move to…</option>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <button type="button" className="btn" onClick={() => moveSelected('rejected')}>Mark rejected</button>
          <button type="button" className="btn danger" onClick={deleteSelected}>Delete {picks.count}</button>
        </SelectionBar>
      )}
      {mailPicks.count > 0 && (
        <SelectionBar
          label="Selected rejections from your email"
          count={mailPicks.count}
          total={mailOrder.length}
          note={namedMail.length < pickedMail.length ? `${plural(pickedMail.length - namedMail.length, 'one has', 'ones have')} no company name yet. Name them on Today first.` : undefined}
          onSelectAll={mailPicks.selectAll}
          onClear={mailPicks.clear}
        >
          <button type="button" className="btn" onClick={ignoreSelectedMail}>Ignore {mailPicks.count}</button>
          <button type="button" className="btn primary" disabled={!namedMail.length} onClick={addSelectedMail}>Add {namedMail.length}</button>
        </SelectionBar>
      )}
    </>
  );
}

interface Pickable {
  selected: boolean;
  onPick: (key: string, range: boolean) => void;
}

function JobCard({ job, onChange, selected, onPick }: { job: Card; onChange: (job: Card, status: Status) => void } & Pickable) {
  return (
    <li className="card" draggable data-pickable data-selected={selected || undefined} onDragStart={(e) => e.dataTransfer.setData('text/plain', job.id)}>
      <Link href={`/jobs/${job.id}`} draggable={false}>
        <strong>{job.company || 'Unknown company'}</strong>
        <span>{job.title || 'Untitled role'}</span>
        {job.location && <span className="card-place">{job.location}</span>}
      </Link>
      <div className="card-foot">
        <span className={`status-select s-${job.status}`}>
          <select aria-label={`Status of ${job.company || job.title}`} value={job.status} onChange={(e) => onChange(job, e.target.value as Status)}>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </span>
        <span className="when">{job.when}</span>
      </div>
      <PickBox checked={selected} label={`Select ${job.company || job.title || 'job'}`} onPick={(range) => onPick(job.id, range)} />
    </li>
  );
}

function FoundCard({ rejection, selected, onPick }: { rejection: FoundRejection } & Pickable) {
  const ids = rejection.ids.map((id) => <input key={id} type="hidden" name="id" value={id} />);
  return (
    <li className="card found-card" data-pickable data-selected={selected || undefined}>
      <div className="found-body">
        <strong>{rejection.company || 'Unknown company'}</strong>
        <span>{rejection.role || rejection.subject}</span>
      </div>
      <div className="card-foot">
        <span className="when">{rejection.when}</span>
        <span className="found-actions">
          <form action={ignoreFoundAction}>{ids}<button type="submit" className="btn quiet">Ignore</button></form>
          {rejection.company ? (
            <form action={addFoundAction}>
              {ids}
              <input type="hidden" name="company" value={rejection.company} />
              <input type="hidden" name="role" value={rejection.role} />
              <button type="submit" className="btn">Add</button>
            </form>
          ) : (
            <Link href="/#found" className="btn">Name it</Link>
          )}
        </span>
      </div>
      <PickBox checked={selected} label={`Select ${rejection.company || 'application'} from your email`} onPick={(range) => onPick(rejection.key, range)} />
    </li>
  );
}
