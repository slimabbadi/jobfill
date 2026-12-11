'use client';

import { filterItems, sortItems } from '@shared/list-view';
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
  email: { from: string; excerpt: string } | null;
  source: string;
}

export function JobTimeline({ timeline, added, timeZone }: { timeline: Event[]; added: string; timeZone: string }) {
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
      {timeline.length > 0 && (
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
              </details>
            ) : (
              <strong>{event.status && <Highlight text={STATUS_LABEL[event.status]} query={view.query} />}</strong>
            )}
            <time dateTime={new Date(event.updatedAt).toISOString()}>{event.when}</time>
          </li>
        ))}
        {timeline.length === 0 && <li><strong>Added</strong><time>{added}</time></li>}
      </ol>
    </section>
  );
}
