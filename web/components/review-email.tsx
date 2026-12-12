'use client';

import { useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { Highlight } from '@shared-ui/ListControls';
import { PickBox } from '@/components/bulk';
import { duringListMutation } from '@/components/use-list-view';
import { READS_AS } from '@/lib/email-kinds';
import { acceptEmailAction, ignoreEmailAction } from '@/lib/actions';
import type { EmailKind } from '@/lib/db/schema';

export interface Choice {
  jobId: string;
  status: Status | '';
}

interface Props {
  email: {
    id: string;
    from: string;
    subject: string;
    excerpt: string;
    kind: EmailKind;
    jobId: string | null;
    /** The model wasn't sure. */
    unsure: boolean;
    reason: string;
    /** What word matching found, when it disagrees with the model. */
    contradicts: { kind: EmailKind; phrase: string } | null;
    when: string;
    company: string;
    title: string;
    receivedAt: number;
  };
  jobs: { id: string; label: string; status: Status }[];
  query: string;
  pick: { selected: boolean; choice: Choice; onPick: (range: boolean) => void; onChoice: (choice: Choice) => void };
}


export const SUGGESTED: Partial<Record<EmailKind, Status>> = {
  received: 'applied',
  interview: 'interviewing',
  offer: 'offer',
  rejected: 'rejected',
};

const OUTCOMES: Status[] = ['applied', 'interviewing', 'offer', 'rejected'];

export function ReviewEmail({ email, jobs, pick, query }: Props) {
  const { jobId, status } = pick.choice;
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();

  const run = (action: () => Promise<void>) =>
    start(async () => {
      setFailed(false);
      try {
        await duringListMutation(action);
      } catch {
        setFailed(true);
      }
    });

  const job = jobs.find((j) => j.id === jobId);
  const changes = job && status && job.status !== status;
  const suggested = SUGGESTED[email.kind];

  return (
    <article className="reply" aria-busy={busy || undefined} data-flagged={email.contradicts ? true : undefined} data-selected={pick.selected || undefined}>
      <header>
        <div className="lead">
          <PickBox checked={pick.selected} label={`Select reply: ${email.subject || 'No subject'}`} onPick={pick.onPick} />
          <h4 className={suggested ? `status s-${suggested}` : 'status s-saved'}>
            {READS_AS[email.kind]}
            {email.unsure && email.kind !== 'unsorted' ? ', probably' : ''}
          </h4>
        </div>
        <span className="when">{email.when}</span>
      </header>
      <p className="subject"><Highlight text={email.subject || 'No subject'} query={query} /></p>
      <p className="from">{email.from}</p>
      {email.contradicts && (
        <p className="flag">
          Word matching reads this as {READS_AS[email.contradicts.kind].toLowerCase()}, from “
          {email.contradicts.phrase.replace(' * ', ' … ')}”. Check the email before deciding.
        </p>
      )}
      {email.unsure && (
        <p className="hint">
          {email.reason
            ? `The model wasn’t sure: ${email.reason}`
            : 'The model wasn’t sure what this is. Check the email before deciding.'}
        </p>
      )}
      {email.reason && !email.unsure && <p className="hint">{email.reason}</p>}
      <blockquote>{email.excerpt}</blockquote>
      <div className="decide">
        <label className="field">
          <span>Job</span>
          <select value={jobId} onChange={(e) => pick.onChoice({ jobId: e.target.value, status })}>
            <option value="">Choose a job</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Change status to</span>
          <select value={status} onChange={(e) => pick.onChoice({ jobId, status: OUTCOMES.find((s) => s === e.target.value) ?? '' })}>
            <option value="">Keep as it is</option>
            {OUTCOMES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <div className="decide-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => run(() => ignoreEmailAction(email.id))}>
            Ignore
          </button>
          <button type="button" className="btn primary" disabled={busy || !jobId} onClick={() => run(() => acceptEmailAction(email.id, jobId, status || null))}>
            {changes ? `Mark as ${STATUS_LABEL[status].toLowerCase()}` : 'Add to job'}
          </button>
        </div>
      </div>
      {failed && <p role="alert" className="problem">That didn’t save. Check your connection and try again.</p>}
    </article>
  );
}
