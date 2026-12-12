'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useActionState } from 'react';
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

type Similar = Awaited<ReturnType<typeof similarJobs>>;

export function JobForm({ job }: { job?: Values }) {
  const [result, action, busy] = useActionState<FormResult | null, FormData>(job ? saveJobAction.bind(null, job.id) : addJobAction, null);
  // Only an add needs the similar-jobs notice; a saved job is already itself.
  const [company, setCompany] = useState(job?.company ?? '');
  const [title, setTitle] = useState(job?.title ?? '');
  const [similar, setSimilar] = useState<Similar>([]);
  const [checkFailed, setCheckFailed] = useState(false);

  useEffect(() => {
    if (job || !company.trim() || !title.trim()) {
      setSimilar([]);
      setCheckFailed(false);
      return;
    }
    let current = true;
    // Typing pauses rarely: one lookup when the owner stops, not one per keystroke.
    const timer = setTimeout(() => {
      findSimilarJobsAction(company, title)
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
  }, [company, title, job]);

  return (
    // React resets a form after its action; the key keeps what was saved on screen.
    <form action={action} className="job-form" key={job ? JSON.stringify(job) : 'new'}>
      <label className="field wide"><span>Link to the posting</span><input type="url" name="url" defaultValue={job?.url} placeholder="https://" /></label>
      <label className="field">
        <span>Company</span>
        <input type="text" name="company" value={company} onChange={(e) => setCompany(e.target.value)} />
      </label>
      <label className="field">
        <span>Role</span>
        <input type="text" name="title" value={title} onChange={(e) => setTitle(e.target.value)} />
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
      <label className="field"><span>Location</span><input type="text" name="location" defaultValue={job?.location} /></label>
      <label className="field"><span>Applied on</span><input type="date" name="appliedOn" defaultValue={job?.appliedOn} /></label>
      {!job && (
        <label className="field">
          <span>Status</span>
          <select name="status" defaultValue="applied">{STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select>
        </label>
      )}
      <label className="field wide"><span>Notes</span><textarea name="notes" rows={6} defaultValue={job?.notes} placeholder="Recruiter’s name, salary range, follow-up dates" /></label>
      <div className="form-actions wide">
        <p role="status">{result?.message} {result?.jobId && <Link href={`/jobs/${result.jobId}`}>Open it</Link>}</p>
        <button type="submit" className="btn primary" disabled={busy}>
          {job ? (busy ? 'Saving…' : 'Save changes') : busy ? 'Adding…' : similar.length ? 'Add anyway' : 'Add job'}
        </button>
      </div>
    </form>
  );
}
