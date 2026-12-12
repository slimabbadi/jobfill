'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useActionState } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import type { FormResult } from '@/lib/actions';
import type { similarJobs } from '@/lib/jobs';
import { addJobAction, findSimilarJobsAction, saveJobAction } from '@/lib/actions';

interface Values {
  id: string;
  company: string;
  title: string;
  location: string;
  url: string;
  notes: string;
  appliedOn: string;
}

interface Draft {
  url: string;
  company: string;
  title: string;
  location: string;
  appliedOn: string;
  notes: string;
  status: Status;
}

type Similar = Awaited<ReturnType<typeof similarJobs>>;

export function JobForm({ job }: { job?: Values }) {
  const [result, action, busy] = useActionState<FormResult | null, FormData>(job ? saveJobAction.bind(null, job.id) : addJobAction, null);
  // Controlled, so a failed submit keeps everything the owner typed.
  const [draft, setDraft] = useState<Draft>(() => ({
    url: job?.url ?? '',
    company: job?.company ?? '',
    title: job?.title ?? '',
    location: job?.location ?? '',
    appliedOn: job?.appliedOn ?? '',
    notes: job?.notes ?? '',
    status: 'applied',
  }));
  const [similar, setSimilar] = useState<Similar>([]);
  const [checkFailed, setCheckFailed] = useState(false);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    // Any change to the pair makes the old match — and its Add anyway marker — stale at once.
    if (key === 'company' || key === 'title') {
      setSimilar([]);
      setCheckFailed(false);
    }
    setDraft((current) => ({ ...current, [key]: value }));
  };

  useEffect(() => {
    if (job || !draft.company.trim() || !draft.title.trim()) {
      setSimilar([]);
      setCheckFailed(false);
      return;
    }
    let current = true;
    // Typing pauses rarely: one lookup when the owner stops, not one per keystroke.
    const timer = setTimeout(() => {
      findSimilarJobsAction(draft.company, draft.title)
        .then((found) => {
          if (!current) return;
          setSimilar(found);
          setCheckFailed(false);
        })
        .catch(() => current && setCheckFailed(true));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [draft.company, draft.title, job]);

  return (
    // A saved job's values arrive as props; the key remounts the form when they change.
    <form action={action} className="job-form" key={job ? JSON.stringify(job) : 'new'}>
      <label className="field wide"><span>Link to the posting</span><input type="url" name="url" value={draft.url} onChange={(e) => set('url', e.target.value)} placeholder="https://" /></label>
      <label className="field">
        <span>Company</span>
        <input type="text" name="company" value={draft.company} onChange={(e) => set('company', e.target.value)} />
      </label>
      <label className="field">
        <span>Role</span>
        <input type="text" name="title" value={draft.title} onChange={(e) => set('title', e.target.value)} />
      </label>
      {similar.length > 0 && (
        <>
          <input type="hidden" name="duplicate" value="ok" />
          <div className="prompt wide" role="note">
            <span>
              You already track {similar[0].company} — {similar[0].title}.{' '}
              <Link href={`/jobs/${similar[0].id}`}>Open it</Link> if this is the same application.
              {similar.length > 1 && ` ${similar.length - 1} more match too.`}
            </span>
            <span className="hint">Add anyway keeps this as a second application.</span>
          </div>
        </>
      )}
      {checkFailed && (
        <p className="hint wide" role="status">
          Couldn’t check for a similar job. You can still add this one.
        </p>
      )}
      <label className="field"><span>Location</span><input type="text" name="location" value={draft.location} onChange={(e) => set('location', e.target.value)} /></label>
      <label className="field"><span>Applied on</span><input type="date" name="appliedOn" value={draft.appliedOn} onChange={(e) => set('appliedOn', e.target.value)} /></label>
      {!job && (
        <label className="field">
          <span>Status</span>
          <select name="status" value={draft.status} onChange={(e) => set('status', e.target.value as Status)}>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
      )}
      <label className="field wide"><span>Notes</span><textarea name="notes" rows={6} value={draft.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Recruiter’s name, salary range, follow-up dates" /></label>
      <div className="form-actions wide">
        <p role="status">{result?.message} {result?.jobId && <Link href={`/jobs/${result.jobId}`}>Open it</Link>}</p>
        <button type="submit" className="btn primary" disabled={busy}>
          {job ? (busy ? 'Saving…' : 'Save changes') : busy ? 'Adding…' : similar.length ? 'Add anyway' : 'Add job'}
        </button>
      </div>
    </form>
  );
}
