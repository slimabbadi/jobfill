'use client';

import { launch } from '@shared/tasks';
import { useId, useState } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { Fold, PickBox, SelectionBar } from '@/components/bulk';
import { ShowMore, useListExpansion } from '@/components/list-expansion';
import { plural, useAddFound, useIgnore } from '@/components/use-bulk';
import { addFoundAction, ignoreFoundAction, loadFoundEvidenceAction } from '@/lib/actions';
import { READS_AS } from '@/lib/email-kinds';
import type { FoundEmail } from '@/lib/emails';
import { gmailMessageUrl, gmailSearchUrl } from '@/lib/gmail-link';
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

/** The dot colour a reading gets. An email with no clear meaning stays neutral. */
const KIND_STATUS: Partial<Record<FoundEmail['kind'], Status>> = {
  received: 'applied',
  interview: 'interviewing',
  offer: 'offer',
  rejected: 'rejected',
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
 * The emails behind one card: loaded only when the owner opens the review, so the list stays
 * narrow until something is actually being checked.
 */
function FoundEvidence({ ids, mailbox, status }: { ids: string[]; mailbox: string; status: Status }) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [messages, setMessages] = useState<FoundEmail[] | null>(null);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [missing, setMissing] = useState(0);

  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const result = await loadFoundEvidenceAction(ids);
      setMessages(result.messages);
      setDeciding(result.deciding);
      setMissing(ids.length - result.messages.length);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const toggle = () => {
    if (open) return setOpen(false);
    setOpen(true);
    if (!messages && !loading) launch('loading the evidence', load);
  };

  const again = (
    <button type="button" className="btn quiet" onClick={() => launch('loading the evidence', load)}>
      Try again
    </button>
  );

  return (
    <>
      <button type="button" className="btn evidence-toggle" aria-expanded={open} aria-controls={panel} onClick={toggle}>
        {ids.length === 1 ? 'Review email' : 'Review emails'}
      </button>
      <div className="evidence" id={panel} hidden={!open} aria-live="polite">
        {loading && <p className="hint">Loading {ids.length === 1 ? 'the email' : 'emails'}…</p>}
        {!loading && failed && (
          <p className="problem" role="alert">These emails couldn’t be loaded. Check your connection and {again}</p>
        )}
        {!loading && !failed && messages?.length === 0 && (
          <p className="hint">
            These emails are no longer waiting in Found in your email. Refresh Today to see where they went. {again}
          </p>
        )}
        {!loading && !failed && !!messages?.length && (
          <>
            <p className="hint">
              {mailbox
                ? `Links open ${mailbox} in Gmail, in a new tab.`
                : 'Gmail isn’t connected, so links open whichever Google account is signed in, in a new tab.'}
            </p>
            {missing > 0 && (
              <p className="hint">
                Only {messages.length} of {ids.length} emails are still waiting. The card may be out of date; refresh
                Today. {again}
              </p>
            )}
            <ol className="evidence-list">
              {messages.map((email) => {
                const disputed = email.wordsKind !== null && email.wordsKind !== email.kind;
                const setsStatus = missing === 0 && email.id === deciding;
                const searchUrl = gmailSearchUrl(email, mailbox);
                return (
                  <li key={email.id} className="evidence-item" data-deciding={setsStatus || undefined}>
                    <header>
                      <span className={`status s-${KIND_STATUS[email.kind] ?? 'saved'}`}>{READS_AS[email.kind]}</span>
                      {setsStatus && <span className="evidence-mark">Sets status: {STATUS_LABEL[status].toLowerCase()}</span>}
                      <time dateTime={email.iso}>{email.when}</time>
                    </header>
                    <p className="subject">{email.subject || 'No subject'}</p>
                    <p className="from">{email.from || 'Sender not recorded'}</p>
                    {email.excerpt ? (
                      <blockquote>{email.excerpt}</blockquote>
                    ) : (
                      <p className="hint">No excerpt was saved for this email. Open it in Gmail to read it.</p>
                    )}
                    {email.partial && (
                      <p className="hint">The saved excerpt is shortened. Open in Gmail for the full message.</p>
                    )}
                    {disputed && email.wordsKind && (
                      <p className="flag">
                        Word matching reads this as {READS_AS[email.wordsKind].toLowerCase()}
                        {email.phrase ? `, from “${email.phrase.replace(' * ', ' … ')}”` : ''}. Jobfill reads it as{' '}
                        {READS_AS[email.kind].toLowerCase()}.
                      </p>
                    )}
                    <div className="row evidence-links">
                      <a className="btn quiet" href={gmailMessageUrl(email.id, mailbox)} target="_blank" rel="noopener noreferrer">
                        Open in Gmail
                      </a>
                      {searchUrl && (
                        <a className="btn quiet" href={searchUrl} target="_blank" rel="noopener noreferrer">
                          Search Gmail
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
    </>
  );
}

/**
 * Applications seen in the mail that aren't on the board. Check the name, then add or ignore, one by
 * one or together. Adding together uses the company and role as they are in each card now.
 */
export function FoundApplications({ found, timeZone, mailbox }: { found: FoundItem[]; timeZone: string; mailbox: string }) {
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
              data-flagged={app.disputed || undefined}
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
                <p className="flag">Word matching reads one of these emails differently. Review them before adding.</p>
              )}
              <FoundEvidence key={app.ids.join('|')} ids={app.ids} mailbox={mailbox} status={app.status} />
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
                  <button type="submit" className="btn primary">Add as {STATUS_LABEL[app.status].toLowerCase()}</button>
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
