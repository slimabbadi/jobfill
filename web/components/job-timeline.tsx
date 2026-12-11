'use client';

import { filterItems, hasFilters, sortItems } from '@shared/list-view';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import type { Status } from '@shared/types';
import { Icon } from '@shared-ui/icons';
import { Highlight, ListControls } from '@shared-ui/ListControls';
import { ExpandEmails } from '@/components/expand-emails';
import { useListView } from '@/components/use-list-view';

interface Event {
  id: string;
  when: string;
  updatedAt: number;
  receivedAt?: number;
  subject?: string;
  status: Status | null;
  /** `open` and `search` are Gmail links; search is null when the email has no subject or sender to search by. */
  email: { from: string; excerpt: string; open: string; search: string | null } | null;
  source: string;
}

export function JobTimeline({ timeline, added, timeZone, footer }: { timeline: Event[]; added: string; timeZone: string; footer?: React.ReactNode }) {
  const { view, update, busy: viewBusy } = useListView('history-');
  const rows = timeline.map((event) => ({
    ...event,
    status: event.status ?? undefined,
    text: [event.email?.from ?? '', event.email?.excerpt ?? '', event.status ? STATUS_LABEL[event.status] : ''],
  }));
  const visible = sortItems(filterItems(rows, view, { timeZone, dateField: 'activity' }), view.sort || 'activity');
  return (
    <section className="panel" aria-labelledby="history-h">
      <div className="panel-head">
        <h2 id="history-h" className="panel-title">What’s happened</h2>
        {visible.filter((event) => event.email).length > 1 && <ExpandEmails target="timeline" />}
      </div>
      {/* Searching, filtering and sorting three events or fewer is noise, unless a saved view is still narrowing them. */}
      {(timeline.length > 3 || hasFilters(view)) && (
        <ListControls label="Search job history" placeholder="Search email or status" view={view} update={update} busy={viewBusy}
          count={visible.length} total={timeline.length} noun="events" dates={['activity', 'received']}
          sources={['Email', 'Status change']} statuses={STATUSES.filter((s) => rows.some((event) => event.status === s))}
          sorts={['activity-oldest']} defaultSort="Newest first" />
      )}
      <ol className="timeline" id="timeline">
        {visible.map((event) => (
          <li key={`${event.source}-${event.id}`} className={event.status ? `s-${event.status}` : 'is-email'}>
            {event.email ? (
              <details>
                <summary><Icon name="mail" /><span><Highlight text={event.subject || 'Email'} query={view.query} /></span></summary>
                <p className="from">{event.email.from}</p>
                <p><Highlight text={event.email.excerpt} query={view.query} /></p>
                <div className="row evidence-links">
                  <a className="btn quiet" href={event.email.open} target="_blank" rel="noopener noreferrer">Open in Gmail</a>
                  {event.email.search && (
                    <a className="btn quiet" href={event.email.search} target="_blank" rel="noopener noreferrer">Search Gmail</a>
                  )}
                </div>
              </details>
            ) : (
              <strong>{event.status && <Highlight text={STATUS_LABEL[event.status]} query={view.query} />}</strong>
            )}
            <time dateTime={new Date(event.updatedAt).toISOString()}>{event.when}</time>
          </li>
        ))}
        {timeline.length === 0 && <li><strong>Added</strong><time>{added}</time></li>}
      </ol>
      {footer}
    </section>
  );
}
