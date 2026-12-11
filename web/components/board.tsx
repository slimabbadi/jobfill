'use client';

import Link from 'next/link';
import { useEffect, useOptimistic, useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import { norm } from '@shared/text';
import { Icon } from '@shared-ui/icons';
import { setStatusAction } from '@/lib/actions';
import { isClosed, STAGES } from '@/lib/stages';

interface Card {
  id: string;
  company: string;
  title: string;
  location: string;
  status: Status;
  when: string;
}

export function Board({ jobs }: { jobs: Card[] }) {
  const [shown, move] = useOptimistic(jobs, (list, next: { id: string; status: Status }) =>
    list.map((j) => (j.id === next.id ? { ...j, status: next.status } : j)),
  );
  const [, start] = useTransition();
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState(1);
  const [over, setOver] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);

  useEffect(() => {
    if (!notice) return;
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
  const closed = found.filter((j) => isClosed(j.status));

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
              {s.label} <span className="count">{found.filter((j) => s.statuses.includes(j.status)).length}</span>
            </button>
          ))}
        </div>

        <div className="board">
          {STAGES.map((s, i) => {
            const cards = found.filter((j) => s.statuses.includes(j.status));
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
                <h2 className={`column-head s-${s.drop}`}>{s.label} <span className="count">{cards.length}</span></h2>
                {cards.length === 0 && <p className="column-empty">{q ? 'No matches.' : s.empty}</p>}
                <ul>{cards.map((j) => <JobCard key={j.id} job={j} onChange={change} />)}</ul>
              </section>
            );
          })}
        </div>

        {closed.length > 0 && (
          <details className="closed" open={q ? true : undefined}>
            <summary><Icon name="chevron" />Closed <span className="count">{closed.length}</span></summary>
            <ul>{closed.map((j) => <JobCard key={j.id} job={j} onChange={change} />)}</ul>
          </details>
        )}
      </div>

      <div role="status" className="toast-area">
        {notice && (
          <div className="toast">
            {notice.text}
            {notice.undo && <button type="button" onClick={notice.undo}>Undo</button>}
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
