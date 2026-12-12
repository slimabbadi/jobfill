'use client';

import { useState, useTransition } from 'react';
import { filterItems, hasFilters, sortItems } from '@shared/list-view';
import { STATUS_LABEL, STATUSES } from '@shared/types';
import type { Status } from '@shared/types';
import { Icon } from '@shared-ui/icons';
import { Highlight, ListControls } from '@shared-ui/ListControls';
import { ExpandEmails } from '@/components/expand-emails';
import { useNotice } from '@/components/notice';
import { useListView } from '@/components/use-list-view';
import { correctAppliedDateAction, setEventDateAction } from '@/lib/actions';

interface Event {
  id: string;
  /** Calendar day in the owner's time zone, for editing a response date. */
  day?: string;
  when: string;
  updatedAt: number;
  receivedAt?: number;
  subject?: string;
  status: Status | null;
  /** `open` and `search` are Gmail links; search is null when the email has no subject or sender to search by. */
  email: { from: string; excerpt: string; open: string; search: string | null } | null;
  /** A reply linked to this job that still waits for the owner's decision on Today. */
  waiting?: boolean;
  source: string;
}

/** Statuses a reply brings: their date can be wrong in the history and is the owner's to correct. */
const RESPONSE_STATUSES = new Set<Status>(['interviewing', 'offer', 'rejected']);

/** An applied date an older add took from its own run, with the date the job itself records. */
export interface AppliedDateCorrection {
  event: string;
  sent: string;
}

export function JobTimeline({ jobId, timeline, added, timeZone, correction, footer }: {
  jobId: string;
  timeline: Event[];
  added: string;
  timeZone: string;
  correction?: AppliedDateCorrection;
  footer?: React.ReactNode;
}) {
  // One search per job: the same URL prefix, but this job's own saved view.
  const { view, update, busy: viewBusy } = useListView('history-', `history-${jobId}`);
  const show = useNotice();
  const [fixing, fix] = useTransition();
  const [saving, save] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);
  const correct = (sent: string) => fix(async () => {
    try {
      const corrected = await correctAppliedDateAction(jobId);
      show(corrected ? `Applied is now dated ${sent}.` : 'This job’s applied date was already right.');
    } catch {
      show('The date didn’t save. Check your connection and try again.', undefined, { failed: true });
    }
  });
  const dated = (day: string) => new Intl.DateTimeFormat('en-GB', {
    timeZone, day: 'numeric', month: 'short', year: 'numeric',
  }).format(new Date(`${day}T12:00:00Z`));
  const retime = (event: { id: string; updatedAt: number; status?: Status }, day: string) => save(async () => {
    try {
      const saved = await setEventDateAction(jobId, event.id, new Date(event.updatedAt).toISOString(), day);
      if (!saved) {
        show('That date changed somewhere else. Reload the page to see it.', undefined, { failed: true });
        return;
      }
      setEditing(null);
      show(`${STATUS_LABEL[event.status!]} is now dated ${dated(day)}.`);
    } catch {
      show('The date didn’t save. Check your connection and try again.', undefined, { failed: true });
    }
  });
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
      {correction && (
        <div className="prompt" role="note">
          <span>
            Applied is dated {correction.event}, the day this job was added; the date sent is {correction.sent}.
            Other dates stay as they are.
          </span>
          <button type="button" className="btn" disabled={fixing} onClick={() => correct(correction.sent)}>
            {fixing ? 'Dating…' : `Date it ${correction.sent}`}
          </button>
        </div>
      )}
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
            <span className="event-meta">
              <time dateTime={new Date(event.updatedAt).toISOString()}>{event.when}</time>
              {event.waiting && <a className="btn quiet date-edit" href="/#replies">Waiting for your check</a>}
              {event.status && RESPONSE_STATUSES.has(event.status) && (
                editing === event.id ? (
                  <form className="event-date" onSubmit={(submit) => {
                    submit.preventDefault();
                    retime(event, String(new FormData(submit.currentTarget).get('day')));
                  }}>
                    <input type="date" name="day" defaultValue={event.day} aria-label={`Date of ${STATUS_LABEL[event.status]}`} required />
                    <button type="submit" className="btn" disabled={saving}>Save</button>
                    <button type="button" className="btn date-edit" disabled={saving} onClick={() => setEditing(null)}>Cancel</button>
                  </form>
                ) : (
                  <button type="button" className="btn date-edit" onClick={() => setEditing(event.id)}>Change date</button>
                )
              )}
            </span>
          </li>
        ))}
        {timeline.length === 0 && <li><strong>Added</strong><time>{added}</time></li>}
      </ol>
      {footer}
    </section>
  );
}
