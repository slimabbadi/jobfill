'use client';

import Link from 'next/link';
import { useActionState, useEffect, useState } from 'react';
import { JOB_SORTS, filterItems, sortItems, sourceLabel } from '@shared/list-view';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import { Highlight, ListControls, listOptions } from '@shared-ui/ListControls';
import { Fold } from '@/components/bulk';
import { ShowMore, useListExpansion } from '@/components/list-expansion';
import { useListView } from '@/components/use-list-view';
import { ScheduleForm } from '@/components/job-schedule';
import { addActivityAction, type FormResult } from '@/lib/actions';
import type { jobCard } from '@/lib/jobs';
import { QUIET_DAYS } from '@/lib/stages';
import { waitScale } from '@/lib/wait-track';

type Job = ReturnType<typeof jobCard>;

const groups = [
  { id: 'waiting', title: 'Waiting to hear', includes: (j: Job) => j.status === 'applied' && j.appliedAt !== null },
  { id: 'talking', title: 'In conversation', includes: (j: Job) => j.status === 'interviewing' || j.status === 'offer' },
  { id: 'unsent', title: 'Not sent yet', includes: (j: Job) => j.status === 'saved' || j.status === 'filled' },
];

export function TodayJobs({ jobs, timeZone }: { jobs: Job[]; timeZone: string }) {
  const { view, update, busy: viewBusy } = useListView('jobs-');
  const relevant = jobs.filter((job) => groups.some((group) => group.includes(job)));
  const visible = sortItems(filterItems(relevant, view, { timeZone }), view.sort);
  const expansion = useListExpansion();
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const todayDay = format.format(new Date());
  const today = Date.parse(todayDay);
  const daysWaiting = (job: Job) => Math.max(0, (today - Date.parse(format.format(job.appliedAt ?? today))) / 86_400_000);

  const groupList = ({ id, title, includes }: (typeof groups)[number]) => {
    if (!relevant.some(includes)) return null;
    const rows = visible.filter(includes);
    if (id === 'waiting' && !view.sort) rows.sort((a, b) => daysWaiting(b) - daysWaiting(a));
    const shown = rows.slice(0, expansion.limit(id));
    // Scale to the lines on screen, so the longest wait you can see fills the track.
    const scale = waitScale(id === 'waiting' ? shown.map(daysWaiting) : [], QUIET_DAYS);
    const listId = `today-${id}-jobs`;
    return (
      <Fold key={id} scope="today" id={id} title={title} count={rows.length}
        hint={id === 'waiting' ? `Lines are scaled to the longest wait shown. Past ${QUIET_DAYS} days, it’s worth a follow-up${scale.tick === null ? '.' : ', marked by the tick.'}` : undefined}>
        {rows.length ? (
          <ul id={listId} className={id === 'waiting' ? 'list waiting' : 'list'}
            data-tick={scale.tick === null ? undefined : ''} style={scale.tick === null ? undefined : { '--due': `${scale.tick}%` } as React.CSSProperties}>
            {shown.map((j) => {
              const days = id === 'waiting' ? daysWaiting(j) : 0;
              const quiet = days >= QUIET_DAYS;
              return (
                <li key={j.id} className={id === 'waiting' ? 'wait-row' : undefined}>
                  <Link href={`/jobs/${j.id}`} className={id === 'waiting' ? 'wait' : 'line'} data-quiet={quiet || undefined}>
                    <span className="who">
                      <strong><Highlight text={j.company || 'Unknown company'} query={view.query} /></strong>
                      <span><Highlight text={j.title} query={view.query} /></span>
                      {j.newReplies > 0 && <span className="new-reply">New reply</span>}
                    </span>
                    {id === 'waiting' ? (
                      <>
                        <span className="track" aria-hidden="true"><span style={{ width: `${scale.fill(days)}%` }} /></span>
                        <span className="days">{days === 0 ? 'Today' : `${days} ${days === 1 ? 'day' : 'days'}`}</span>
                      </>
                    ) : <span className={`status s-${j.status}`}>{STATUS_LABEL[j.status]}</span>}
                  </Link>
                  {id === 'waiting' && <FollowUp jobId={j.id} today={todayDay} />}
                </li>
              );
            })}
          </ul>
        ) : <p className="hint">No matches in this group.</p>}
        <ShowMore listId={listId} total={rows.length} expanded={expansion.isExpanded(id)} onToggle={() => expansion.toggle(id)} />
      </Fold>
    );
  };

  return (
    <section aria-label="Today’s jobs" className="today-jobs">
      <ListControls label="Search today’s jobs" placeholder="Search company, role or place" view={view} update={update} busy={viewBusy}
        count={visible.length} total={relevant.length} noun="jobs" dates={['applied', 'activity']}
        statuses={STATUSES.filter((s) => relevant.some((j) => j.status === s))}
        sources={listOptions(relevant.map((j) => sourceLabel(j.source)))}
        companies={listOptions(relevant.map((j) => j.company))}
        sorts={JOB_SORTS} flags={['replies', 'disputed', 'unnamed']} />
      {groupList(groups[0])}
      <div className="split">{groups.slice(1).map(groupList)}</div>
    </section>
  );
}

/**
 * The quick follow-up on a waiting row. Opening it only shows the schedule form, prefilled for
 * this job and today; the schedule changes when the owner confirms, and the job's status never does.
 */
function FollowUp({ jobId, today }: { jobId: string; today: string }) {
  const [open, setOpen] = useState(false);
  const [result, action, busy] = useActionState<FormResult | null, FormData>(addActivityAction.bind(null, jobId), null);

  // A saved follow-up closes the form; its row appears in the schedule above.
  useEffect(() => {
    if (result?.message === 'Scheduled.') setOpen(false);
  }, [result]);

  if (!open) {
    return <button type="button" className="btn quiet" onClick={() => setOpen(true)}>Follow up</button>;
  }
  return (
    <div className="follow-up">
      <p className="hint">Adds to the schedule on this job. The job’s status stays as it is.</p>
      {/* A save that landed closes this form; opening it again starts clean. */}
      <ScheduleForm action={action} busy={busy} today={today} submit="Schedule" result={result?.message === 'Scheduled.' ? null : result} />
      <button type="button" className="btn quiet" onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}
