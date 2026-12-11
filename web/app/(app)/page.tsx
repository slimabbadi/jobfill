import type { Metadata } from 'next';
import Link from 'next/link';
import { STATUS_LABEL } from '@shared/types';
import { Icon } from '@shared-ui/icons';
import { FoundApplications } from '@/components/found-applications';
import { ReviewEmail } from '@/components/review-email';
import { requireOwner } from '@/lib/auth';
import { ago, daysSince, isThisWeek, longDate } from '@/lib/dates';
import { db } from '@/lib/db';
import { contradicts, foundApplications, pendingEmails } from '@/lib/emails';
import { listJobs } from '@/lib/jobs';
import { isClosed, QUIET_DAYS } from '@/lib/stages';

export const metadata: Metadata = { title: 'Today' };

const SHOWN = 12;

export default async function Today() {
  await requireOwner();
  const [jobs, emails, found] = await Promise.all([listJobs(db), pendingEmails(db), foundApplications(db)]);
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
        <span className="topbar-meta">{longDate(new Date())}</span>
      </div>

      <div className="content">
        <header className="lede">
          <h2 className="headline">{headline}</h2>
          {jobs.length > 0 && (
            <dl className="stats">
              {stats.map((s) => {
                const body = (
                  <>
                    <dt>{s.label}</dt>
                    <dd data-loud={s.loud || undefined}>
                      {s.value}
                      {s.note && <span>{s.note}</span>}
                    </dd>
                  </>
                );
                return s.href && s.value ? (
                  <a key={s.label} href={s.href} className="stat">{body}</a>
                ) : (
                  <div key={s.label} className="stat">{body}</div>
                );
              })}
            </dl>
          )}
        </header>

        {jobs.length === 0 && (
          <section className="empty">
            <p>Bring over the jobs you track in the extension, or add your first one.</p>
            <div className="row">
              <Link href="/settings" className="btn primary"><Icon name="upload" />Import a backup</Link>
              <Link href="/jobs/new" className="btn"><Icon name="plus" />Add job</Link>
            </div>
          </section>
        )}

        {emails.length > 0 && (
          <section id="replies" aria-labelledby="replies-h">
            <h3 id="replies-h" className="group">Replies to check <span className="count">{emails.length}</span></h3>
            <div className="replies">
              {emails.map((e) => (
                <ReviewEmail
                  key={e.id}
                  email={{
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
                  }}
                  jobs={choices}
                />
              ))}
            </div>
          </section>
        )}

        {found.length > 0 && <FoundApplications found={found} />}

        {waiting.length > 0 && (
          <section id="waiting" aria-labelledby="waiting-h">
            <div className="group-head">
              <h3 id="waiting-h" className="group">Waiting to hear <span className="count">{waiting.length}</span></h3>
              <p className="hint">Each line grows with every day of silence. Past {QUIET_DAYS} days, it’s worth a follow-up.</p>
            </div>
            <ul className="list waiting" style={{ '--due': `${(QUIET_DAYS / longest) * 100}%` } as React.CSSProperties}>
              {waiting.slice(0, SHOWN).map((j) => (
                <li key={j.id}>
                  <Link href={`/jobs/${j.id}`} className="wait" data-quiet={j.days >= QUIET_DAYS || undefined}>
                    <span className="who"><strong>{j.company || 'Unknown company'}</strong><span>{j.title}</span></span>
                    <span className="track" aria-hidden="true">
                      <span style={{ width: `${Math.max(1, (j.days / longest) * 100)}%` }} />
                    </span>
                    <span className="days">{j.days === 0 ? 'Today' : `${j.days} ${j.days === 1 ? 'day' : 'days'}`}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {waiting.length > SHOWN && <Link href="/board" className="more">See all {waiting.length}<Icon name="chevron" /></Link>}
          </section>
        )}

        <div className="split">
          {interviewing.length > 0 && (
            <section id="talking" aria-labelledby="talking-h">
              <h3 id="talking-h" className="group">In conversation <span className="count">{interviewing.length}</span></h3>
              <ul className="list">
                {interviewing.map((j) => (
                  <li key={j.id}>
                    <Link href={`/jobs/${j.id}`} className="line">
                      <span className="who"><strong>{j.company || 'Unknown company'}</strong><span>{j.title}</span></span>
                      <span className={`status s-${j.status}`}>{STATUS_LABEL[j.status]}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {toSend.length > 0 && (
            <section aria-labelledby="unsent-h">
              <h3 id="unsent-h" className="group">Not sent yet <span className="count">{toSend.length}</span></h3>
              <ul className="list">
                {toSend.slice(0, 5).map((j) => (
                  <li key={j.id}>
                    <Link href={`/jobs/${j.id}`} className="line">
                      <span className="who"><strong>{j.company || 'Unknown company'}</strong><span>{j.title}</span></span>
                      <span className={`status s-${j.status}`}>{j.status === 'filled' ? 'Form filled, not sent' : 'Saved'}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
