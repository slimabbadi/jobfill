import type { Metadata } from 'next';
import Link from 'next/link';
import { STATUS_LABEL } from '@shared/types';
import { sourceLabel } from '@shared/list-view';
import { analytics, defaultRange, durationLabel, rangeLabel, resolveRange, weekJobs, weekLabel } from '@/lib/analytics';
import { requireOwner } from '@/lib/auth';
import { dayOf, shortDate, timeZone } from '@/lib/dates';
import { db } from '@/lib/db';
import styles from './analytics.module.css';

export const metadata: Metadata = { title: 'Analytics' };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export default async function Analytics({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[]; to?: string | string[]; week?: string | string[] }>;
}) {
  await requireOwner();
  const now = new Date();
  const params = await searchParams;
  const range = resolveRange(one(params.from), one(params.to), now);
  const standard = defaultRange(now);
  const data = await analytics(db, range);

  const today = dayOf(now);
  const zone = timeZone.replace(/_/g, ' ');
  const endYear = Number(range.to.slice(0, 4));
  const max = Math.max(1, ...data.weeks.map((week) => week.count));
  const custom = range.from !== standard.from || range.to !== standard.to;
  const wantedWeek = one(params.week);
  const selectedWeek = data.weeks.some((week) => week.week === wantedWeek) ? wantedWeek : undefined;
  const countedJobs = selectedWeek ? await weekJobs(db, range, selectedWeek) : [];
  const rangeQuery = `from=${range.from}&to=${range.to}`;

  const percent = (count: number, total = data.sent) => (total ? Math.round((count / total) * 100) : 0);
  const percentLabel = (count: number, total = data.sent) => {
    const value = percent(count, total);
    return count > 0 && value === 0 ? '<1' : String(value);
  };
  const width = (count: number, total = data.sent) => (count ? Math.max(percent(count, total), 2) : 0);

  // Sent is the denominator; every later row counts a job once, however far it got.
  const steps = [
    { key: 'sent', label: 'Sent', count: data.sent, tone: 'sent' },
    { key: 'heard', label: 'Heard back', count: data.heard, tone: 'neutral' },
    { key: 'interviewing', label: 'Interviewed', count: data.interviewing, tone: 'interviewing' },
    { key: 'offers', label: 'Offers', count: data.offers, tone: 'offer' },
  ];

  return (
    <>
      <div className="topbar">
        <h1 className="crumb">Analytics</h1>
      </div>

      <div className="content">
        <header className={styles.lede}>
          <form className={styles.range} method="get" action="/analytics" aria-label="Date range">
            <label className={`field ${styles.dateField}`}>
              <span>From</span>
              <input type="date" name="from" defaultValue={range.from} max={today} />
            </label>
            <label className={`field ${styles.dateField}`}>
              <span>To</span>
              <input type="date" name="to" defaultValue={range.to} max={today} />
            </label>
            <button type="submit" className="btn">Show</button>
            {custom && <Link className="btn quiet" href="/analytics">Last 12 weeks</Link>}
          </form>
          <p className={styles.rangeNote}>
            {rangeLabel(range)} · {data.weeks.length} {data.weeks.length === 1 ? 'week' : 'weeks'} ·
            weeks start Monday in {zone}.
          </p>
        </header>

        {data.sent === 0 ? (
          <section className={styles.empty} aria-labelledby="analytics-empty-h">
            <h2 id="analytics-empty-h">No applications sent in this range</h2>
            <p>Widen the dates above to include earlier applications. Jobs you saved but haven’t sent stay out of the count.</p>
            <div className="row">
              <Link href="/board" className="btn">Open the board</Link>
              <Link href="/jobs/new" className="btn primary">Add job</Link>
            </div>
          </section>
        ) : (
          <>
          <div className={styles.grid}>
            <section className={styles.panel} aria-labelledby="weekly-h">
              <div className={styles.panelHead}>
                <h2 id="weekly-h">Weekly applications</h2>
                <p>When you sent them. Weeks start Monday, so a week at either edge only counts the days inside the range.</p>
              </div>
              <table className={styles.chart}>
                <caption className={styles.srOnly}>
                  Applications sent each week from {rangeLabel(range)}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Week</th>
                    <th scope="col">Sent</th>
                  </tr>
                </thead>
                <tbody>
                  {data.weeks.map((week) => {
                    const open = selectedWeek === week.week;
                    const href = open
                      ? `/analytics?${rangeQuery}`
                      : `/analytics?${rangeQuery}&week=${week.week}`;
                    return (
                      <tr key={week.week} data-week={week.week} data-current={open || undefined}>
                        <th scope="row">
                          <Link href={href} aria-current={open ? 'true' : undefined} aria-label={`${weekLabel(week.week, endYear)}: ${week.count} ${week.count === 1 ? 'application' : 'applications'}`}>
                            {weekLabel(week.week, endYear)}
                          </Link>
                        </th>
                        <td>
                          <span className={styles.barRow}>
                            <span className={styles.track} aria-hidden="true">
                              <span
                                className={styles.bar}
                                data-zero={week.count === 0 || undefined}
                                style={{ width: `${(week.count / max) * 100}%` }}
                              />
                            </span>
                            <span className={styles.weekCount}>{week.count}</span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>

            <section className={styles.panel} aria-labelledby="outcomes-h" aria-describedby="outcomes-note">
              <div className={styles.panelHead}>
                <h2 id="outcomes-h">What came back</h2>
                <p>Of the {data.sent} {data.sent === 1 ? 'application' : 'applications'} sent in this range.</p>
              </div>
              <ul className={styles.funnel}>
                {steps.map((step) => (
                  <li key={step.key} className={styles.step} data-step={step.key} data-tone={step.tone}>
                    <div className={styles.stepHead}>
                      <span className={styles.stepLabel}>{step.label}</span>
                      <span className={styles.stepValue}>
                        <strong>{step.count}</strong>
                        <span>
                          {percentLabel(step.count)}%
                          <span className={styles.srOnly}> of {data.sent} sent</span>
                        </span>
                      </span>
                    </div>
                    <span className={styles.funnelTrack} aria-hidden="true">
                      <span style={{ width: `${width(step.count)}%` }} />
                    </span>
                  </li>
                ))}
              </ul>
              <p className={styles.note} id="outcomes-note">
                Heard back is counted from the status changes you confirmed — a job that ever reached
                interviewing, offer or rejected — not from every email reply. A rejection alone
                doesn’t count as an interview; interviewed includes offers. Each job counts once,
                and deleted jobs and jobs you never sent stay out.
              </p>
            </section>
          </div>

          <div className={styles.grid}>
            <section className={styles.panel} aria-labelledby="sources-h">
              <div className={styles.panelHead}>
                <h2 id="sources-h">Where they came from</h2>
                <p>Applications per source, and the share that reached interviewing or later.</p>
              </div>
              <table className={styles.sources}>
                <caption className={styles.srOnly}>
                  Applications per source and the share that reached interviewing or later
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Source</th>
                    <th scope="col">Sent</th>
                    <th scope="col">Reached interview</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sources.map((source) => (
                    <tr key={source.source || 'none'} data-source={source.source || 'none'}>
                      <th scope="row">{source.source ? sourceLabel(source.source) : 'No source'}</th>
                      <td className={styles.sourceSent}>{source.sent}</td>
                      <td>
                        <span className={styles.barRow}>
                          <span className={styles.track} aria-hidden="true">
                            <span
                              className={styles.bar}
                              data-zero={source.interviewing === 0 || undefined}
                              style={{ width: `${width(source.interviewing, source.sent)}%` }}
                            />
                          </span>
                          <span className={styles.weekCount}>
                            {source.interviewing} · {percentLabel(source.interviewing, source.sent)}%
                          </span>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className={styles.note}>
                “Reached interview” counts a job once when it ever reached interviewing or offer.
                Rejected without an interview doesn’t count. The source is the posting’s site, as
                recorded when the job was added.
              </p>
            </section>

            <section className={styles.panel} aria-labelledby="stages-h">
              <div className={styles.panelHead}>
                <h2 id="stages-h">Average time in stage</h2>
                <p>How long these applications sat in each stage before the next confirmed change.</p>
              </div>
              {data.stages.length ? (
                <ul className={styles.stages}>
                  {data.stages.map((stage) => (
                    <li key={stage.status} className={`s-${stage.status}`} data-stage={stage.status}>
                      <span className="status">{STATUS_LABEL[stage.status]}</span>
                      <span className={styles.stageDays}>{durationLabel(stage.days)}</span>
                      <span className={styles.stageSpans}>
                        {stage.spans} {stage.spans === 1 ? 'span' : 'spans'}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.note}>No stage has been completed yet in this range.</p>
              )}
              <p className={styles.note}>
                Time in stage is worked out from the status timeline: the gap between one confirmed
                change and the next. A stage that is still running has no end yet, so it isn’t
                counted. Nothing is stored, so a corrected date moves the average too.
              </p>
            </section>
          </div>

          {selectedWeek && (
            <section className={styles.panel} aria-labelledby="week-jobs-h">
              <div className={styles.panelHead}>
                <h2 id="week-jobs-h">Week of {weekLabel(selectedWeek, endYear)}</h2>
                <p>
                  The {countedJobs.length} {countedJobs.length === 1 ? 'application' : 'applications'} counted
                  in that week. <Link href={`/analytics?${rangeQuery}`}>Close</Link>
                </p>
              </div>
              {countedJobs.length ? (
                <ul className={`list ${styles.weekList}`}>
                  {countedJobs.map((job) => (
                    <li key={job.id}>
                      <Link href={`/jobs/${job.id}`}>
                        <span className="who">
                          <strong>{job.company || 'Unknown company'}</strong>
                          <span>{job.title || 'Untitled role'}</span>
                        </span>
                        <span className={`status s-${job.status}`}>{STATUS_LABEL[job.status]}</span>
                        <span className={styles.weekSource}>{job.source ? sourceLabel(job.source) : 'No source'}</span>
                        <time dateTime={job.appliedAt.toISOString()}>{shortDate(job.appliedAt)}</time>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.note}>No applications were sent in that week inside this range.</p>
              )}
            </section>
          )}
          </>
        )}
      </div>
    </>
  );
}
