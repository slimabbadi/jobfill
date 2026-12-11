'use client';

import { useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { acceptEmailAction, ignoreEmailAction } from '@/lib/actions';
import type { EmailKind } from '@/lib/db/schema';

interface Props {
  email: { id: string; from: string; subject: string; excerpt: string; kind: EmailKind; jobId: string | null; unsure: boolean; when: string };
  jobs: { id: string; label: string; status: Status }[];
}

const READS_AS: Record<EmailKind, string> = {
  received: 'Application received',
  interview: 'Interview invitation',
  offer: 'Job offer',
  rejected: 'Rejection',
  other: 'About an application',
  unsorted: 'Not sorted yet',
};

const SUGGESTED: Partial<Record<EmailKind, Status>> = {
  received: 'applied',
  interview: 'interviewing',
  offer: 'offer',
  rejected: 'rejected',
};

const OUTCOMES: Status[] = ['applied', 'interviewing', 'offer', 'rejected'];

export function ReviewEmail({ email, jobs }: Props) {
  const [jobId, setJobId] = useState(email.jobId ?? '');
  const [status, setStatus] = useState<Status | ''>(SUGGESTED[email.kind] ?? '');
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();

  const run = (action: () => Promise<void>) =>
    start(async () => {
      setFailed(false);
      try {
        await action();
      } catch {
        setFailed(true);
      }
    });

  const job = jobs.find((j) => j.id === jobId);
  const changes = job && status && job.status !== status;

  return (
    <article className="reply">
      <header>
        <h2>{READS_AS[email.kind]}{email.unsure && email.kind !== 'unsorted' ? ', probably' : ''}</h2>
        <span className="soft">{email.when}</span>
      </header>
      <p className="subject">{email.subject || 'No subject'}</p>
      <p className="soft from">{email.from}</p>
      <blockquote>{email.excerpt}</blockquote>
      <div className="decide">
        <label className="field">
          <span>Job</span>
          <select value={jobId} onChange={(e) => setJobId(e.target.value)}>
            <option value="">Choose a job</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Change status to</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as Status | '')}>
            <option value="">Keep as it is</option>
            {OUTCOMES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <button type="button" className="btn primary" disabled={busy || !jobId} onClick={() => run(() => acceptEmailAction(email.id, jobId, status || null))}>
          {changes ? `Mark as ${STATUS_LABEL[status].toLowerCase()}` : 'Add to job'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => run(() => ignoreEmailAction(email.id))}>
          Ignore
        </button>
      </div>
      {failed && <p role="alert" className="problem">That didn’t save. Check your connection and try again.</p>}
    </article>
  );
}
