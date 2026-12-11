'use client';

import Link from 'next/link';
import { JOB_SORTS, filterItems, sortItems, sourceLabel } from '@shared/list-view';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import { Highlight, ListControls, listOptions } from '@shared-ui/ListControls';
import { Fold } from '@/components/bulk';
import { ShowMore, useListExpansion } from '@/components/list-expansion';
import { useListView } from '@/components/use-list-view';
import type { jobCard } from '@/lib/jobs';
import { QUIET_DAYS } from '@/lib/stages';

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
  const today = Date.parse(format.format(new Date()));
  const daysWaiting = (job: Job) => Math.max(0, (today - Date.parse(format.format(job.appliedAt ?? today))) / 86_400_000);

  const groupList = ({ id, title, includes }: (typeof groups)[number]) => {
    if (!relevant.some(includes)) return null;
    const rows = visible.filter(includes);
    if (id === 'waiting' && !view.sort) rows.sort((a, b) => daysWaiting(b) - daysWaiting(a));
    const longest = Math.max(QUIET_DAYS * 2, ...rows.map(daysWaiting));
    const listId = `today-${id}-jobs`;
    return (
      <Fold key={id} scope="today" id={id} title={title} count={rows.length}
        hint={id === 'waiting' ? `Each line grows with every day of silence. Past ${QUIET_DAYS} days, it’s worth a follow-up.` : undefined}>
        {rows.length ? (
          <ul id={listId} className={id === 'waiting' ? 'list waiting' : 'list'} style={id === 'waiting' ? { '--due': `${(QUIET_DAYS / longest) * 100}%` } as React.CSSProperties : undefined}>
            {rows.slice(0, expansion.limit(id)).map((j) => {
              const days = id === 'waiting' ? daysWaiting(j) : 0;
              return (
                <li key={j.id}>
                  <Link href={`/jobs/${j.id}`} className={id === 'waiting' ? 'wait' : 'line'} data-quiet={days >= QUIET_DAYS || undefined}>
                    <span className="who">
                      <strong><Highlight text={j.company || 'Unknown company'} query={view.query} /></strong>
                      <span><Highlight text={j.title} query={view.query} /></span>
                    </span>
                    {id === 'waiting' ? (
                      <>
                        <span className="track" aria-hidden="true"><span style={{ width: `${Math.max(1, (days / longest) * 100)}%` }} /></span>
                        <span className="days">{days === 0 ? 'Today' : `${days} ${days === 1 ? 'day' : 'days'}`}</span>
                      </>
                    ) : <span className={`status s-${j.status}`}>{STATUS_LABEL[j.status]}</span>}
                  </Link>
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
        sources={listOptions(relevant.map((j) => sourceLabel(j.source)))} companies={listOptions(relevant.map((j) => j.company))}
        sorts={JOB_SORTS} flags={['replies', 'disputed', 'unnamed']} />
      {groupList(groups[0])}
      <div className="split">{groups.slice(1).map(groupList)}</div>
    </section>
  );
}
