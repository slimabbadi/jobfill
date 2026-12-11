import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { STATUS_LABEL } from '@shared/types';
import { Icon } from '@shared-ui/icons';
import { ExpandEmails } from '@/components/expand-emails';
import { JobForm } from '@/components/job-form';
import { DeleteJob, StatusPicker } from '@/components/job-status';
import { requireOwner } from '@/lib/auth';
import { dayOf, shortDate } from '@/lib/dates';
import { db } from '@/lib/db';
import { getJob } from '@/lib/jobs';

// The title and the page both need the job; read it once per request.
const loadJob = cache((id: string) => getJob(db, id));

export async function generateMetadata({ params }: PageProps<'/jobs/[id]'>): Promise<Metadata> {
  await requireOwner();
  const found = await loadJob((await params).id);
  const name = found && [found.job.company, found.job.title].filter(Boolean).join(', ');
  return { title: name || 'Job' };
}

export default async function JobPage({ params }: PageProps<'/jobs/[id]'>) {
  await requireOwner();
  const found = await loadJob((await params).id);
  if (!found) notFound();
  const { job, events, emails } = found;
  const timeline = [
    ...events.map((e) => ({ id: e.id, at: e.at, status: e.status, email: null })),
    ...emails.map((e) => ({ id: e.id, at: e.receivedAt, status: null, email: e })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <>
      <div className="topbar">
        <nav aria-label="Breadcrumb" className="crumbs">
          <Link href="/board">Jobs</Link>
          <Icon name="chevron" />
          <span aria-current="page">{job.company || job.title || 'Job'}</span>
        </nav>
        {job.url && (
          <div className="topbar-actions">
            <a className="btn" href={job.url} target="_blank" rel="noreferrer">Open posting<Icon name="external" /></a>
          </div>
        )}
      </div>

      <div className="content">
        <header className="job-head">
          <h1>{job.title || 'Untitled role'}</h1>
          <p>{[job.company, job.location].filter(Boolean).join(', ')}</p>
        </header>
        <StatusPicker jobId={job.id} status={job.status} />
        <div className="job">
          <section className="panel" aria-labelledby="history-h">
            <div className="panel-head">
              <h2 id="history-h" className="panel-title">What’s happened</h2>
              {emails.length > 1 && <ExpandEmails target="timeline" />}
            </div>
            <ol className="timeline" id="timeline">
              {timeline.map((t) => (
                <li key={t.id} className={t.status ? `s-${t.status}` : 'is-email'}>
                  {t.email ? (
                    <details>
                      <summary><Icon name="mail" />{t.email.subject || 'Email'}</summary>
                      <p className="from">{t.email.from}</p>
                      <p>{t.email.excerpt}</p>
                    </details>
                  ) : (
                    <strong>{t.status && STATUS_LABEL[t.status]}</strong>
                  )}
                  <time dateTime={t.at.toISOString()}>{shortDate(t.at)}</time>
                </li>
              ))}
              {timeline.length === 0 && <li><strong>Added</strong><time>{shortDate(job.createdAt)}</time></li>}
            </ol>
          </section>
          <section className="panel" aria-labelledby="details-h">
            <h2 id="details-h" className="panel-title">Details</h2>
            <JobForm job={{ id: job.id, company: job.company, title: job.title, location: job.location, url: job.url, notes: job.notes, appliedOn: job.appliedAt ? dayOf(job.appliedAt) : '' }} />
            <div className="panel-foot">
              <DeleteJob jobId={job.id} name={job.title || job.company} />
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
