import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Icon } from '@shared-ui/icons';
import { GmailPrompt } from '@/components/gmail-prompt';
import { JobReferencePanel } from '@/components/job-reference';
import { JobTimeline } from '@/components/job-timeline';
import { JobForm } from '@/components/job-form';
import { JobSchedule } from '@/components/job-schedule';
import { DeleteJob, StatusPicker } from '@/components/job-status';
import { ARRANGEMENT_LABEL } from '@shared/types';
import { stageDurations } from '@/lib/analytics';
import { requireOwner } from '@/lib/auth';
import { ACTIVITY_LABEL } from '@/lib/activity-kind';
import { listJobActivities } from '@/lib/activities';
import { dayOf, dayLabel, daysSince, shortDate, timeZone } from '@/lib/dates';
import { db } from '@/lib/db';
import { connectedMailbox } from '@/lib/gmail-account';
import { gmailJobSearchUrl, gmailMessageUrl, gmailSearchUrl } from '@/lib/gmail-link';
import { companyOptions, getJob, importedAppliedEvent } from '@/lib/jobs';
import { readJobReference } from '@/lib/references';
import { isClosed, QUIET_DAYS } from '@/lib/stages';
import { saveJobReferenceAction } from '@/lib/actions';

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
  const id = (await params).id;
  const found = await loadJob(id);
  if (!found) notFound();
  const [mailbox, activities, reference, companies] = await Promise.all([
    connectedMailbox(db),
    listJobActivities(db, id),
    readJobReference(db, id),
    companyOptions(db),
  ]);
  const { job, events, emails } = found;
  const stages = stageDurations(events);
  const now = new Date();
  const today = dayOf(now);
  const timeline = [
    ...events.map((e) => ({ id: e.id, updatedAt: e.at.getTime(), day: dayOf(e.at), when: shortDate(e.at), status: e.status, email: null, source: 'Status change' })),
    ...emails.map((e) => ({ id: e.id, updatedAt: e.receivedAt.getTime(), receivedAt: e.receivedAt.getTime(), when: shortDate(e.receivedAt), status: null, email: { from: e.from, excerpt: e.excerpt, open: gmailMessageUrl(e.id, mailbox), search: gmailSearchUrl(e, mailbox) }, subject: e.subject, source: 'Email' })),
  ];

  // How long an application has gone unanswered, so the page says whether it needs a nudge.
  const waited = job.status === 'applied' && job.appliedAt ? daysSince(job.appliedAt) : null;
  const quiet = waited !== null && waited >= QUIET_DAYS;
  const sentOn = job.appliedAt ? shortDate(job.appliedAt) : '';

  const search = mailbox && !emails.length ? gmailJobSearchUrl(job, mailbox) : null;
  // An older add wrote its own date as the first status. The owner can put the job's own date
  // back, one job at a time.
  const staleApplied = importedAppliedEvent(job, events);
  const correction = staleApplied && job.appliedAt
    ? { event: shortDate(staleApplied.at), sent: shortDate(job.appliedAt) }
    : undefined;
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
          {(job.arrangement || job.salary || job.favourite || job.tags.length > 0) && (
            <p className="job-meta">
              {job.favourite && <span className="job-flag">Favourite</span>}
              {job.arrangement && <span>{ARRANGEMENT_LABEL[job.arrangement]}</span>}
              {job.salary && <span>Salary {job.salary}</span>}
              {job.tags.map((tag) => <span key={tag} className="job-tag">{tag}</span>)}
            </p>
          )}
          {waited !== null && (
            <p className="job-wait" data-quiet={quiet || undefined}>
              {waited === 0 ? 'Applied today.' : `Applied ${sentOn}, ${waited === 1 ? 'yesterday' : `${waited} days ago`}.`}
              {quiet && ' Worth a follow-up.'}
            </p>
          )}
        </header>
        <StatusPicker jobId={job.id} status={job.status} />
        <JobSchedule
          jobId={job.id}
          closed={isClosed(job.status)}
          today={today}
          items={activities.map((a) => ({
            id: a.id, kind: a.kind, day: a.day, time: a.time, notes: a.notes, done: !!a.completedAt,
            label: a.time ? `${ACTIVITY_LABEL[a.kind]} at ${a.time}` : ACTIVITY_LABEL[a.kind],
            when: dayLabel(a.day, now),
            over: !a.completedAt && a.day < today,
          }))}
        />
        <JobReferencePanel
          key={job.id}
          jobId={job.id}
          initialValue={reference}
          save={saveJobReferenceAction}
        />
        <div className="job">
          <JobTimeline jobId={job.id} timeline={timeline} added={shortDate(job.createdAt)} timeZone={timeZone} correction={correction} footer={footer} stages={stages} />
          <section className="panel" aria-labelledby="details-h">
            <h2 id="details-h" className="panel-title">Details</h2>
            <JobForm
              job={{
                id: job.id, company: job.company, title: job.title, location: job.location, url: job.url,
                notes: job.notes, appliedOn: job.appliedAt ? dayOf(job.appliedAt) : '', salary: job.salary,
                arrangement: job.arrangement, tags: job.tags, favourite: job.favourite,
              }}
              companies={companies.map((row) => row.company)}
            />
            <div className="panel-foot">
              <DeleteJob jobId={job.id} name={job.title || job.company} />
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
