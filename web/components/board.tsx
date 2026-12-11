'use client';

import Link from 'next/link';
import { useEffect, useOptimistic, useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import { norm } from '@shared/text';
import { Icon } from '@shared-ui/icons';
import { addFoundAction, ignoreFoundAction, setStatusAction } from '@/lib/actions';
import { STAGES } from '@/lib/stages';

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

export function Board({ jobs, rejections }: { jobs: Card[]; rejections: FoundRejection[] }) {
  const [shown, move] = useOptimistic(jobs, (list, next: { id: string; status: Status }) =>
    list.map((j) => (j.id === next.id ? { ...j, status: next.status } : j)),
  );
  const [, start] = useTransition();
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState(1);
  const [over, setOver] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);

  useEffect(() => {
    // A failure stays until it's dismissed, so it can't vanish before it's read.
    if (!notice?.undo) return;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  function change(job: Card, status: Status, canUndo = true) {
    if (job.status === status) return;
    start(async () => {
      move({ id: job.id, status });
      try {
        await setStatusAction(job.id, status);
        setNotice({
          text: `${job.company || 'Job'} moved to ${STATUS_LABEL[status]}.`,
          undo: canUndo ? () => change({ ...job, status }, job.status, false) : undefined,
        });
      } catch {
        setNotice({ text: `${job.company || 'The job'} couldn’t be moved. Check your connection and try again.` });
      }
    });
  }

  const q = norm(query);
  const found = shown.filter((j) => !q || norm(`${j.company} ${j.title} ${j.location}`).includes(q));
  const withdrawn = found.filter((j) => j.status === 'withdrawn');
  const fromMail = rejections.filter((r) => !q || norm(`${r.company} ${r.role} ${r.subject}`).includes(q));

  return (
    <>
      <div className="topbar">
        <h1 className="crumb">Jobs <span className="count">{shown.length}</span></h1>
        <div className="topbar-actions">
          <label className="search">
            <Icon name="search" />
            <input type="search" aria-label="Search jobs" placeholder="Search company, role or place" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      </div>

      <div className="content wide">
        <div className="stage-tabs" role="group" aria-label="Stage">
          {STAGES.map((s, i) => (
            <button key={s.label} type="button" aria-pressed={stage === i} onClick={() => setStage(i)}>
              {s.label} <span className="count">{found.filter((j) => s.statuses.includes(j.status)).length + (s.drop === 'rejected' ? fromMail.length : 0)}</span>
            </button>
          ))}
        </div>

        <div className="board">
          {STAGES.map((s, i) => {
            const cards = found.filter((j) => s.statuses.includes(j.status));
            const mail = s.drop === 'rejected' ? fromMail : [];
            return (
              <section
                key={s.label}
                aria-label={s.label}
                data-current={stage === i || undefined}
                data-over={over === i || undefined}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(i);
                }}
                onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const job = shown.find((j) => j.id === e.dataTransfer.getData('text/plain'));
                  if (job && !s.statuses.includes(job.status)) change(job, s.drop);
                }}
              >
                <h2 className={`column-head s-${s.drop}`}>{s.label} <span className="count">{cards.length + mail.length}</span></h2>
                {cards.length + mail.length === 0 && <p className="column-empty">{q ? 'No matches.' : s.empty}</p>}
                <ul>{cards.map((j) => <JobCard key={j.id} job={j} onChange={change} />)}</ul>
                {mail.length > 0 && (
                  <>
                    <p className="column-note">From your email, not on the board yet</p>
                    <ul>{mail.map((r) => <FoundCard key={r.key} rejection={r} />)}</ul>
                  </>
                )}
              </section>
            );
          })}
        </div>

        {withdrawn.length > 0 && (
          <details className="closed" open={q ? true : undefined}>
            <summary><Icon name="chevron" />Withdrawn <span className="count">{withdrawn.length}</span></summary>
            <ul>{withdrawn.map((j) => <JobCard key={j.id} job={j} onChange={change} />)}</ul>
          </details>
        )}
      </div>

      <div role="status" className="toast-area">
        {notice && (
          <div className="toast">
            {notice.text}
            {notice.undo ? <button type="button" onClick={notice.undo}>Undo</button> : <button type="button" onClick={() => setNotice(null)}>Dismiss</button>}
          </div>
        )}
      </div>
    </>
  );
}

function JobCard({ job, onChange }: { job: Card; onChange: (job: Card, status: Status) => void }) {
  return (
    <li className="card" draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', job.id)}>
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
    </li>
  );
}

function FoundCard({ rejection }: { rejection: FoundRejection }) {
  const ids = rejection.ids.map((id) => <input key={id} type="hidden" name="id" value={id} />);
  return (
    <li className="card found-card">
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
    </li>
  );
}
