import type { Metadata } from 'next';
import Link from 'next/link';
import { Tally } from '@shared-ui/Tally';
import { ReviewEmail } from '@/components/review-email';
import { requireOwner } from '@/lib/auth';
import { ago, daysSince, isThisWeek, longDate } from '@/lib/dates';
import { db } from '@/lib/db';
import { pendingEmails } from '@/lib/emails';
import { listJobs } from '@/lib/jobs';
import { isClosed, QUIET_DAYS } from '@/lib/stages';

export const metadata: Metadata = { title: 'Today' };

const SHOWN = 12;

export default async function Today() {
  await requireOwner();
  const [jobs, emails] = await Promise.all([listJobs(db), pendingEmails(db)]);
  const sent = jobs.flatMap((j) => (j.appliedAt ? [j.appliedAt] : []));
  const thisWeek = sent.filter((d) => isThisWeek(d)).length;
  const today = sent.filter((d) => daysSince(d) === 0).length;

  const interviewing = jobs.filter((j) => j.status === 'interviewing' || j.status === 'offer');
  const waiting = jobs
    .flatMap((j) => (j.status === 'applied' && j.appliedAt ? [{ ...j, days: daysSince(j.appliedAt) }] : []))
    .sort((a, b) => b.days - a.days);
  const toSend = jobs.filter((j) => j.status === 'saved' || j.status === 'filled');
  const quiet = waiting.filter((j) => j.days >= QUIET_DAYS).length;
  const longest = Math.max(QUIET_DAYS * 2, waiting[0]?.days ?? 0);
  const choices = jobs.map((j) => ({ id: j.id, label: [j.company, j.title].filter(Boolean).join(', '), status: j.status }));

  const headline = emails.length
    ? `${emails.length} ${emails.length === 1 ? 'reply' : 'replies'} to check`
    : quiet
      ? `${quiet} ${quiet === 1 ? 'application has' : 'applications have'} gone quiet`
      : jobs.some((j) => !isClosed(j.status))
        ? 'You’re all caught up'
        : 'Start your job list';

  return (
    <>
      <header className="opening">
        <div>
          <h1>{headline}</h1>
          <p className="soft">{longDate(new Date())}</p>
        </div>
        {jobs.length > 0 && (
          <div className="week">
            {thisWeek > 0 && <Tally count={thisWeek} today={today} />}
            <p>{thisWeek ? `${thisWeek} sent this week` : 'None sent yet this week'}</p>
          </div>
        )}
      </header>

      {jobs.length === 0 && (
        <section className="start">
          <p>Bring over the jobs you track in the extension, or add your first one.</p>
          <div className="row">
            <Link href="/settings" className="btn primary">Import a backup</Link>
            <Link href="/jobs/new" className="btn">Add job</Link>
          </div>
        </section>
      )}

      {emails.length > 0 && (
        <section aria-label="Replies to check" className="replies">
          {emails.map((e) => (
            <ReviewEmail
              key={e.id}
              email={{ id: e.id, from: e.from, subject: e.subject, excerpt: e.excerpt, kind: e.kind, jobId: e.jobId, unsure: e.confidence < 0.75, when: ago(e.receivedAt) }}
              jobs={choices}
            />
          ))}
        </section>
      )}

      {interviewing.length > 0 && (
        <section>
          <h2>In conversation</h2>
          <ul className="lines">
            {interviewing.map((j) => (
              <li key={j.id}>
                <Link href={`/jobs/${j.id}`} className="plain-line">
                  <span><strong>{j.company || 'Unknown company'}</strong> {j.title}</span>
                  <span className={`pill s-${j.status}`}>{j.status === 'offer' ? 'Offer' : 'Interviewing'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {waiting.length > 0 && (
        <section>
          <h2>Waiting to hear</h2>
          <p className="soft">Each line grows with every day of silence. Past {QUIET_DAYS} days, it’s worth a follow-up.</p>
          <ul className="lines waiting" style={{ '--due': `${(QUIET_DAYS / longest) * 100}%` } as React.CSSProperties}>
            {waiting.slice(0, SHOWN).map((j) => (
              <li key={j.id}>
                <Link href={`/jobs/${j.id}`} className="wait" data-quiet={j.days >= QUIET_DAYS || undefined}>
                  <span className="who"><strong>{j.company || 'Unknown company'}</strong> <span>{j.title}</span></span>
                  <span className="track" aria-hidden="true">
                    <span style={{ width: `${Math.max(1, (j.days / longest) * 100)}%` }} />
                  </span>
                  <span className="days">{j.days === 0 ? 'Today' : `${j.days} ${j.days === 1 ? 'day' : 'days'}`}</span>
                </Link>
              </li>
            ))}
          </ul>
          {waiting.length > SHOWN && <p><Link href="/board">See all {waiting.length}</Link></p>}
        </section>
      )}

      {toSend.length > 0 && (
        <section>
          <h2>Not sent yet</h2>
          <ul className="lines">
            {toSend.slice(0, 5).map((j) => (
              <li key={j.id}>
                <Link href={`/jobs/${j.id}`} className="plain-line">
                  <span><strong>{j.company || 'Unknown company'}</strong> {j.title}</span>
                  <span className="soft">{j.status === 'filled' ? 'Form filled, not sent' : 'Saved'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
