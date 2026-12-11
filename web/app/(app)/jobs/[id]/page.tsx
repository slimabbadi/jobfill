import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Icon } from '@shared-ui/icons';
import { GmailPrompt } from '@/components/gmail-prompt';
import { JobTimeline } from '@/components/job-timeline';
import { JobForm } from '@/components/job-form';
import { DeleteJob, StatusPicker } from '@/components/job-status';
import { requireOwner } from '@/lib/auth';
import { dayOf, daysSince, shortDate, timeZone } from '@/lib/dates';
import { db } from '@/lib/db';
import { connectedMailbox } from '@/lib/gmail-account';
import { gmailJobSearchUrl, gmailMessageUrl, gmailSearchUrl } from '@/lib/gmail-link';
import { getJob } from '@/lib/jobs';
import { QUIET_DAYS } from '@/lib/stages';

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
  const [found, mailbox] = await Promise.all([loadJob((await params).id), connectedMailbox(db)]);
  if (!found) notFound();
  const { job, events, emails } = found;
  const timeline = [
    ...events.map((e) => ({ id: e.id, updatedAt: e.at.getTime(), when: shortDate(e.at), status: e.status, email: null, source: 'Status change' })),
    ...emails.map((e) => ({ id: e.id, updatedAt: e.receivedAt.getTime(), receivedAt: e.receivedAt.getTime(), when: shortDate(e.receivedAt), status: null, email: { from: e.from, excerpt: e.excerpt, open: gmailMessageUrl(e.id, mailbox), search: gmailSearchUrl(e, mailbox) }, subject: e.subject, source: 'Email' })),
  ];

  // How long an application has gone unanswered, so the page says whether it needs a nudge.
  const waited = job.status === 'applied' && job.appliedAt ? daysSince(job.appliedAt) : null;
  const quiet = waited !== null && waited >= QUIET_DAYS;
  const sentOn = job.appliedAt ? shortDate(job.appliedAt) : '';

  const search = mailbox && !emails.length ? gmailJobSearchUrl(job, mailbox) : null;
  const footer = !mailbox
    ? <GmailPrompt>Connect Gmail to see this job’s replies here.</GmailPrompt>
    : search && (
        <p className="prompt">
          <span>No emails are filed under this job yet.</span>
          <a className="btn" href={search} target="_blank" rel="noopener noreferrer">Search Gmail<Icon name="external" /></a>
        </p>
      );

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
          {waited !== null && (
            <p className="job-wait" data-quiet={quiet || undefined}>
              {waited === 0 ? 'Applied today.' : `Applied ${sentOn}, ${waited === 1 ? 'yesterday' : `${waited} days ago`}.`}
              {quiet && ' Worth a follow-up.'}
            </p>
          )}
        </header>
        <StatusPicker jobId={job.id} status={job.status} />
        <div className="job">
          <JobTimeline timeline={timeline} added={shortDate(job.createdAt)} timeZone={timeZone} footer={footer} />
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
