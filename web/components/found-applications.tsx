'use client';

import { useMemo, useRef, useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { Fold, PickBox, SelectionBar } from '@/components/bulk';
import { useNotice } from '@/components/notice';
import { addFoundAction, ignoreFoundAction } from '@/lib/actions';
import type { AddedFound } from '@/lib/bulk';
import { bulkAddFoundAction, bulkIgnoreEmailsAction, bulkRestoreIgnoredAction, bulkUndoAddedFoundAction } from '@/lib/bulk-actions';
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
  /** Word matching read one of its emails differently from the model. */
  disputed: boolean;
  /** How long ago the last email came, already worded. */
  last: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const FAILED = 'That didn’t save. Check your connection and try again.';

/**
 * Applications seen in the mail that aren't on the board. Check the name, then add or ignore, one by
 * one or together. Adding together uses the company and role as they are in each card now.
 */
export function FoundApplications({ found }: { found: FoundItem[] }) {
  const order = useMemo(() => found.map((f) => f.key), [found]);
  const picks = useSelection('found', order);
  const forms = useRef(new Map<string, HTMLFormElement>());
  const [busy, start] = useTransition();
  const show = useNotice();

  const picked = found.filter((f) => picks.has(f.key));
  // What the card says now, so a name the owner fixed is the name that is added.
  const typed = (f: FoundItem) => {
    const form = forms.current.get(f.key);
    const data = form && new FormData(form);
    return { company: String(data?.get('company') ?? f.company).trim(), role: String(data?.get('role') ?? f.role).trim() };
  };
  const ready = picked.filter((f) => typed(f).company && !f.disputed);
  const left = picked.length - ready.length;

  function add() {
    // Read again now: the names may have been edited since the bar was drawn.
    const items = picked.filter((f) => !f.disputed).map((f) => ({ ids: f.ids, ...typed(f) })).filter((item) => item.company);
    start(async () => {
      try {
        const { added } = await bulkAddFoundAction(items);
        picks.clear();
        show(`${plural(added.length, 'application')} added to the board.`, added.length ? () => undoAdd(added) : undefined);
      } catch {
        show(FAILED);
      }
    });
  }

  function undoAdd(added: AddedFound[]) {
    start(async () => {
      try {
        const { restored } = await bulkUndoAddedFoundAction(added);
        show(`Took ${plural(restored, 'application')} off the board again.`);
      } catch {
        show(FAILED);
      }
    });
  }

  function ignore() {
    const ids = picked.flatMap((f) => f.ids);
    start(async () => {
      try {
        const { ignored } = await bulkIgnoreEmailsAction(ids, 'found');
        picks.clear();
        show(`${plural(picked.length, 'application')} ignored.`, ignored.length ? () => unignore(ignored) : undefined);
      } catch {
        show(FAILED);
      }
    });
  }

  function unignore(ids: string[]) {
    start(async () => {
      try {
        await bulkRestoreIgnoredAction(ids, 'found');
        show('Brought them back.');
      } catch {
        show(FAILED);
      }
    });
  }

  const everyone = picks.count === found.length;
  return (
    <Fold
      scope="today"
      id="found"
      title="Found in your email"
      count={found.length}
      hint="Applications your inbox knows about that aren’t on the board yet. Check the company, then add them."
      tools={found.length > 1 && (
        <span className="group-tools">
          <button type="button" className="btn quiet" onClick={everyone ? picks.clear : picks.selectAll}>
            {everyone ? 'Select none' : 'Select all'}
          </button>
        </span>
      )}
    >
      <div className="replies" aria-busy={busy || undefined} onKeyDown={picks.onKeyDown}>
        {found.map((app) => {
          const emails = app.ids.length;
          return (
            <form
              key={app.key}
              ref={(form) => {
                if (form) forms.current.set(app.key, form);
                else forms.current.delete(app.key);
              }}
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
              <p className="subject">{app.subject || 'No subject'}</p>
              {app.disputed && (
                <p className="flag">Word matching reads one of these emails differently. Check before adding.</p>
              )}
              <div className="decide">
                <label className="field">
                  <span>Company</span>
                  <input name="company" defaultValue={app.company} required maxLength={200} placeholder="Company name" />
                </label>
                <label className="field">
                  <span>Role</span>
                  <input name="role" defaultValue={app.role} maxLength={300} placeholder="Optional" />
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
      {picks.count > 0 && (
        <SelectionBar
          label="Selected applications"
          count={picks.count}
          total={found.length}
          note={left ? `${plural(left, 'application')} won’t be added: no company name, or flagged. Check those one by one.` : undefined}
          onSelectAll={picks.selectAll}
          onClear={picks.clear}
        >
          <button type="button" className="btn" disabled={busy} onClick={ignore}>Ignore {picks.count}</button>
          <button type="button" className="btn primary" disabled={busy || !ready.length} onClick={add}>Add {ready.length}</button>
        </SelectionBar>
      )}
    </Fold>
  );
}
