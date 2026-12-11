import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { STATUS_LABEL } from '@shared/types';
import { JobForm } from '@/components/job-form';
import { DeleteJob, StatusPicker } from '@/components/job-status';
import { requireOwner } from '@/lib/auth';
import { dayOf, shortDate } from '@/lib/dates';
import { db } from '@/lib/db';
import { getJob } from '@/lib/jobs';

export const metadata: Metadata = { title: 'Job' };

export default async function JobPage({ params }: PageProps<'/jobs/[id]'>) {
  await requireOwner();
  const found = await getJob(db, (await params).id);
  if (!found) notFound();
  const { job, events, emails } = found;
  const timeline = [
    ...events.map((e) => ({ id: e.id, at: e.at, status: e.status, email: null })),
    ...emails.map((e) => ({ id: e.id, at: e.receivedAt, status: null, email: e })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <>
      <p><Link href="/board">Back to jobs</Link></p>
      <header className="opening job-head">
        <div>
          <h1>{job.title || 'Untitled role'}</h1>
          <p>{[job.company, job.location].filter(Boolean).join(', ')}</p>
        </div>
        {job.url && <a className="btn" href={job.url} target="_blank" rel="noreferrer">Open posting</a>}
      </header>
      <StatusPicker jobId={job.id} status={job.status} />
      <div className="job">
        <section>
          <h2>What’s happened</h2>
          <ol className="timeline">
            {timeline.map((t) => (
              <li key={t.id} className={t.status ? `s-${t.status}` : undefined}>
                <time dateTime={t.at.toISOString()} className="soft">{shortDate(t.at)}</time>
                {t.email ? (
                  <details>
                    <summary>{t.email.subject || 'Email'}</summary>
                    <p className="soft">{t.email.from}</p>
                    <p>{t.email.excerpt}</p>
                  </details>
                ) : (
                  <strong>{t.status && STATUS_LABEL[t.status]}</strong>
                )}
              </li>
            ))}
            {timeline.length === 0 && <li><time className="soft">{shortDate(job.createdAt)}</time><strong>Added</strong></li>}
          </ol>
        </section>
        <section>
          <h2>Details</h2>
          <JobForm job={{ id: job.id, company: job.company, title: job.title, location: job.location, url: job.url, notes: job.notes, appliedOn: job.appliedAt ? dayOf(job.appliedAt) : '' }} />
          <DeleteJob jobId={job.id} name={job.title || job.company} />
        </section>
      </div>
    </>
  );
}
