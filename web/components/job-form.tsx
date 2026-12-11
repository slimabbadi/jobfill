'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import type { FormResult } from '@/lib/actions';
import { addJobAction, saveJobAction } from '@/lib/actions';

interface Values {
  id: string;
  company: string;
  title: string;
  location: string;
  url: string;
  notes: string;
  appliedOn: string;
}

export function JobForm({ job }: { job?: Values }) {
  const [result, action, busy] = useActionState<FormResult | null, FormData>(job ? saveJobAction.bind(null, job.id) : addJobAction, null);
  return (
    // React resets a form after its action; the key keeps what was saved on screen.
    <form action={action} className="job-form" key={job ? JSON.stringify(job) : 'new'}>
      <label className="field wide"><span>Link to the posting</span><input type="url" name="url" defaultValue={job?.url} placeholder="https://" /></label>
      <label className="field"><span>Company</span><input type="text" name="company" defaultValue={job?.company} /></label>
      <label className="field"><span>Role</span><input type="text" name="title" defaultValue={job?.title} /></label>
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
        <button type="submit" className="btn primary" disabled={busy}>{job ? (busy ? 'Saving…' : 'Save changes') : busy ? 'Adding…' : 'Add job'}</button>
      </div>
    </form>
  );
}
