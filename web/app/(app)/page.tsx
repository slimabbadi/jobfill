import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@shared-ui/icons';
import { FoldAll } from '@/components/bulk';
import { GmailHealthPanel } from '@/components/gmail-health';
import { FoundApplications } from '@/components/found-applications';
import { TodayJobs } from '@/components/today-jobs';
import { ReplyList } from '@/components/reply-list';
import { WhatsNew } from '@/components/whats-new';
import { requireOwner } from '@/lib/auth';
import { ACTIVITY_LABEL } from '@/lib/activity-kind';
import { dueActivities } from '@/lib/activities';
import { ago, agoInline, dayLabel, dayOf, daysSince, isThisWeek, longDate, timeZone } from '@/lib/dates';
import { db } from '@/lib/db';
import { contradicts, foundApplications, pendingEmails } from '@/lib/emails';
import { gmailHealth, gmailHealthRow } from '@/lib/gmail-account';
import { jobCard, listJobCards } from '@/lib/jobs';
import { isClosed, QUIET_DAYS } from '@/lib/stages';
import { TodaySchedule } from '@/components/today-schedule';

export const metadata: Metadata = { title: 'Today' };

export default async function Today() {
  await requireOwner();
  const [jobs, emails, found, account, due] = await Promise.all([
    listJobCards(db),
    pendingEmails(db),
    foundApplications(db),
    gmailHealthRow(db),
    dueActivities(db),
  ]);
  const mailbox = account?.email ?? '';
  // What the worker last recorded, so the line below never claims more than happened.
  const health = gmailHealth(account);
  const now = new Date();
  const todayDay = dayOf(now);
  const sent = jobs.flatMap((j) => (j.appliedAt ? [j.appliedAt] : []));
  const thisWeek = sent.filter((d) => isThisWeek(d)).length;
  const today = sent.filter((d) => daysSince(d) === 0).length;

  const interviewing = jobs.filter((j) => j.status === 'interviewing' || j.status === 'offer');
  const waiting = jobs.filter((j) => j.status === 'applied' && j.appliedAt);
  const toSend = jobs.filter((j) => j.status === 'saved' || j.status === 'filled');
  const quiet = waiting.filter((j) => j.appliedAt && daysSince(j.appliedAt) >= QUIET_DAYS).length;
  const cards = jobs.map(jobCard);
  const choices = cards.map((j) => ({
    id: j.id, label: [j.company, j.title].filter(Boolean).join(', '), status: j.status,
    company: j.company, title: j.title, location: j.location, notes: j.notes,
  }));

  // What arrived, as the owner names it: the job a reply is for, else the subject. Mail bodies stay out.
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const news = {
    replies: emails.map((e) => {
      const job = e.jobId ? jobById.get(e.jobId) : undefined;
      const company = job?.company || e.company;
      const role = job ? job.title : e.role;
      return {
        id: e.id, kind: e.kind, when: ago(e.receivedAt),
        label: [company, role].filter(Boolean).join(', ') || e.subject || 'No subject',
      };
    }),
    found: found.map((f) => ({
      key: f.key, ids: f.ids, status: f.status, when: ago(f.last),
      label: [f.company, f.role].filter(Boolean).join(', ') || f.subject || 'No subject',
    })),
  };

  // The sections on the page, for folding them all at once.
  const sections = [
    emails.length && 'replies',
    found.length && 'found',
    due.length && 'schedule',
    waiting.length && 'waiting',
    interviewing.length && 'talking',
    toSend.length && 'unsent',
  ].filter((id): id is string => !!id);

  const allClosed = jobs.length > 0 && jobs.every((j) => isClosed(j.status));
  const headline = emails.length
    ? `${emails.length} ${emails.length === 1 ? 'reply' : 'replies'} to check`
    : quiet
      ? `${quiet} ${quiet === 1 ? 'application has' : 'applications have'} gone quiet`
      : found.length
        ? `${found.length} ${found.length === 1 ? 'application' : 'applications'} found in your email to review`
        : jobs.length
          ? 'You’re all caught up'
          : 'Start your job list';

  const stats = [
    { label: 'In conversation', value: interviewing.length, href: '#talking' },
    { label: 'Waiting to hear', value: waiting.length, href: '#waiting' },
    { label: `Quiet for ${QUIET_DAYS}+ days`, value: quiet, loud: quiet > 0, href: '#waiting' },
    { label: 'Sent this week', value: thisWeek, note: today ? `${today} today` : undefined },
  ];

  return (
    <>
      <div className="topbar">
        <h1 className="crumb">Today</h1>
        <div className="topbar-actions">
          <span className="topbar-meta">{longDate(new Date())}</span>
          <FoldAll scope="today" ids={sections} />
        </div>
      </div>

      <div className="content">
        <header className="lede">
          <h2 className="headline">{headline}</h2>
          {jobs.length > 0 && (
            <dl className="stats">
              {stats.map((s) => (
                <div key={s.label} className="stat">
                  <dt>{s.href && s.value ? <a href={s.href} className="stat-link">{s.label}</a> : s.label}</dt>
                  <dd data-loud={s.loud || undefined}>
                    {s.value}
                    {s.note && <span>{s.note}</span>}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </header>

        <WhatsNew replies={news.replies} found={news.found} />

        {jobs.length === 0 && !found.length && (
          <section className="empty">
            <p>Bring over the jobs you track in the extension, or add your first one.</p>
            <div className="row">
              <Link href="/settings" className="btn primary"><Icon name="upload" />Import a backup</Link>
              <Link href="/jobs/new" className="btn"><Icon name="plus" />Add job</Link>
            </div>
          </section>
        )}

        {allClosed && !emails.length && !found.length && (
          <section className="empty">
            <p>Every job on your list is closed. Add the next one, or look back at the board.</p>
            <div className="row">
              <Link href="/jobs/new" className="btn primary"><Icon name="plus" />Add job</Link>
              <Link href="/board" className="btn">Open the board</Link>
            </div>
          </section>
        )}

        {emails.length > 0 && (
          <ReplyList
            emails={emails.map((e) => ({
              id: e.id,
              from: e.from,
              subject: e.subject,
              excerpt: e.excerpt,
              kind: e.kind,
              jobId: e.jobId,
              unsure: e.confidence !== null && e.confidence < 0.75,
              reason: e.reason,
              contradicts: contradicts(e) ? { kind: e.wordsKind!, phrase: e.phrase } : null,
              when: ago(e.receivedAt),
              receivedAt: e.receivedAt.getTime(), company: e.company, title: e.role,
            }))}
            jobs={choices}
            timeZone={timeZone}
          />
        )}

        {found.length > 0 && (
          <FoundApplications
            timeZone={timeZone}
            mailbox={mailbox}
            found={found.map((f) => ({
              key: f.key,
              company: f.company,
              role: f.role,
              status: f.status,
              ids: f.ids,
              subject: f.subject,
              text: f.subjects,
              receivedAt: f.last.getTime(),
              disputed: f.disputed,
              last: agoInline(f.last),
            }))}
          />
        )}

        <TodaySchedule
          today={todayDay}
          rows={due.map((a) => ({
            id: a.id,
            jobId: a.jobId,
            day: a.day,
            over: a.day < todayDay,
            label: a.time ? `${ACTIVITY_LABEL[a.kind]} at ${a.time}` : ACTIVITY_LABEL[a.kind],
            job: [a.company, a.title].filter(Boolean).join(', ') || 'Unknown company',
            notes: a.notes,
            when: dayLabel(a.day, now),
          }))}
        />

        {(waiting.length > 0 || interviewing.length > 0 || toSend.length > 0) && (
          <TodayJobs jobs={cards} timeZone={timeZone} />
        )}

        {jobs.length > 0 && <GmailHealthPanel health={health} />}
      </div>
    </>
  );
}
