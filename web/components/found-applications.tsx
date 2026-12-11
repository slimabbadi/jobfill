'use client';

import { useState } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { Fold, PickBox, SelectionBar } from '@/components/bulk';
import { ShowMore, useListExpansion } from '@/components/list-expansion';
import { plural, useAddFound, useIgnore } from '@/components/use-bulk';
import { addFoundAction, ignoreFoundAction } from '@/lib/actions';
import { MAIL_SORTS, MAIL_STATUSES, filterItems, sortItems } from '@shared/list-view';
import { Highlight, ListControls, listOptions } from '@shared-ui/ListControls';
import { useListView } from '@/components/use-list-view';
import { useSelection } from '@shared-ui/useSelection';

const STAGE: Partial<Record<Status, string>> = {
  applied: 'Applied',
  interviewing: 'Interviewing',
  offer: 'Offer',
  rejected: 'Rejected',
};

export interface FoundItem {
  key: string;
  company: string;
  role: string;
  status: Status;
  ids: string[];
  subject: string;
  text: string[];
  receivedAt: number;
  /** Word matching read one of its emails differently from the model. */
  disputed: boolean;
  /** How long ago the last email came, already worded. */
  last: string;
}

/**
 * Applications seen in the mail that aren't on the board. Check the name, then add or ignore, one by
 * one or together. Adding together uses the company and role as they are in each card now.
 */
export function FoundApplications({ found, timeZone }: { found: FoundItem[]; timeZone: string }) {
  const { view, update, busy: viewBusy } = useListView('found-');
  const expansion = useListExpansion();
  // The company and role as they are in each card now, so a name the owner fixed is the name that is added.
  const [edits, setEdits] = useState<Record<string, { company?: string; role?: string }>>({});
  const nameOf = (f: FoundItem) => (edits[f.key]?.company ?? f.company).trim();
  const roleOf = (f: FoundItem) => (edits[f.key]?.role ?? f.role).trim();
  const edit = (key: string, change: { company?: string; role?: string }) => setEdits((now) => ({ ...now, [key]: { ...now[key], ...change } }));

  const rows = found.map((f) => ({ ...f, title: f.role }));
  const visible = sortItems(filterItems(rows, view, { timeZone, dateField: 'received' }), view.sort);
  const shown = visible.slice(0, expansion.limit('found'));
  const picks = useSelection('found', shown.map((f) => f.key));
  const picked = shown.filter((f) => picks.has(f.key));
  const ready = picked.filter((f) => nameOf(f) && !f.disputed);
  const left = picked.length - ready.length;
  const adding = useAddFound(picks.clear);
  const ignoring = useIgnore('found', (n) => plural(n, 'application'), picks.clear);
  const busy = adding.busy || ignoring.busy;

  const everyone = picks.count === shown.length;
  return (
    <Fold
      scope="today"
      id="found"
      title="Found in your email"
      count={visible.length}
      hint="Applications your inbox knows about that aren’t on the board yet. Check the company, then add them."
      tools={shown.length > 1 && (
        <span className="group-tools">
          <button type="button" className="btn quiet" onClick={everyone ? picks.clear : picks.selectAll}>
            {everyone ? 'Select none' : 'Select all'}
          </button>
        </span>
      )}
    >
      <ListControls label="Search found applications" placeholder="Search subject, company or role" view={view} update={update}
        count={visible.length} total={found.length} noun="applications" busy={viewBusy} dates={['received']} statuses={MAIL_STATUSES}
        companies={listOptions(rows.map((f) => f.company))} sorts={MAIL_SORTS} defaultSort="Newest first" flags={['disputed', 'unnamed']} />
      <div id="today-found-list" className="replies" aria-busy={busy || undefined} onKeyDown={picks.onKeyDown}>
        {shown.map((app) => {
          const emails = app.ids.length;
          return (
            <form
              key={app.key}
              action={addFoundAction}
              className="reply"
              data-selected={picks.has(app.key) || undefined}
            >
              {app.ids.map((id) => <input key={id} type="hidden" name="id" value={id} />)}
              <header>
                <div className="lead">
                  <PickBox checked={picks.has(app.key)} label={`Select ${app.company || app.subject || 'application'}`} onPick={(range) => picks.toggle(app.key, range)} />
                  <h4 className={`status s-${app.status}`}>{STAGE[app.status] ?? STATUS_LABEL[app.status]}</h4>
                </div>
                <span className="when">
                  {emails} {emails === 1 ? 'email' : 'emails'}, last {app.last}
                </span>
              </header>
              <p className="subject"><Highlight text={app.subject || 'No subject'} query={view.query} /></p>
              {app.disputed && (
                <p className="flag">Word matching reads one of these emails differently. Check before adding.</p>
              )}
              <div className="decide">
                <label className="field">
                  <span>Company</span>
                  <input name="company" value={edits[app.key]?.company ?? app.company} onChange={(e) => edit(app.key, { company: e.target.value })} required maxLength={200} placeholder="Company name" />
                </label>
                <label className="field">
                  <span>Role</span>
                  <input name="role" value={edits[app.key]?.role ?? app.role} onChange={(e) => edit(app.key, { role: e.target.value })} maxLength={300} placeholder="Optional" />
                </label>
                <div className="decide-actions">
                  <button type="submit" formAction={ignoreFoundAction} formNoValidate className="btn">Ignore</button>
                  <button type="submit" className="btn primary">Add to board</button>
                </div>
              </div>
            </form>
          );
        })}
      </div>
      <ShowMore listId="today-found-list" total={visible.length} expanded={expansion.isExpanded('found')} onToggle={() => expansion.toggle('found')} />
      {picks.count > 0 && (
        <SelectionBar
          label="Selected applications"
          count={picks.count}
          total={shown.length}
          note={left ? `${plural(left, 'application')} won’t be added: no company name, or flagged. Check those one by one.` : undefined}
          onSelectAll={picks.selectAll}
          onClear={picks.clear}
        >
          <button type="button" className="btn" disabled={busy} onClick={() => ignoring.ignore(picked.flatMap((f) => f.ids), picked.length)}>Ignore {picks.count}</button>
          <button type="button" className="btn primary" disabled={busy || !ready.length} onClick={() => adding.add(ready.map((f) => ({ ids: f.ids, company: nameOf(f), role: roleOf(f) })), 'the board')}>Add {ready.length}</button>
        </SelectionBar>
      )}
    </Fold>
  );
}
