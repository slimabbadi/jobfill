'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { ARRANGEMENT_LABEL, ARRANGEMENTS, STATUS_LABEL, STATUSES } from '@shared/types';
import type { Arrangement } from '@shared/types';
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
  salary?: string;
  arrangement?: Arrangement | null;
  tags?: string[];
  favourite?: boolean;
}

export function JobForm({ job, companies = [] }: { job?: Values; companies?: string[] }) {
  const [result, action, busy] = useActionState<FormResult | null, FormData>(job ? saveJobAction.bind(null, job.id) : addJobAction, null);
  return (
    // React resets a form after its action; the key keeps what was saved on screen.
    <form action={action} className="job-form" key={job ? JSON.stringify(job) : 'new'}>
      <label className="field wide"><span>Link to the posting</span><input type="url" name="url" defaultValue={job?.url} placeholder="https://" /></label>
      <label className="field"><span>Company</span><input type="text" name="company" defaultValue={job?.company} list="jobfill-companies" autoComplete="off" /></label>
      <label className="field"><span>Role</span><input type="text" name="title" defaultValue={job?.title} /></label>
      <label className="field"><span>Location</span><input type="text" name="location" defaultValue={job?.location} /></label>
      <label className="field"><span>Applied on</span><input type="date" name="appliedOn" defaultValue={job?.appliedOn} /></label>
      <label className="field"><span>Salary</span><input type="text" name="salary" defaultValue={job?.salary} placeholder="80–95k €" /></label>
      <label className="field">
        <span>Work arrangement</span>
        <select name="arrangement" defaultValue={job?.arrangement ?? ''}>
          <option value="">Not set</option>
          {ARRANGEMENTS.map((a) => <option key={a} value={a}>{ARRANGEMENT_LABEL[a]}</option>)}
        </select>
      </label>
      <label className="field wide">
        <span>Tags</span>
        <input type="text" name="tags" defaultValue={job?.tags?.join(', ')} placeholder="Frontend, Berlin, Referral" />
      </label>
      <label className="check wide">
        <input type="checkbox" name="favourite" defaultChecked={job?.favourite} />
        <span>Favourite</span>
      </label>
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
      <datalist id="jobfill-companies">
        {companies.map((company) => <option key={company} value={company} />)}
      </datalist>
    </form>
  );
}
