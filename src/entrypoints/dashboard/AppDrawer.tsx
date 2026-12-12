import { useEffect, useRef, useState } from 'react';
import type { Application, Status } from '@/lib/types';
import { STATUS_LABEL, STATUSES } from '@/lib/types';
import { relativeDay } from '@/lib/dates';
import { extractJob, urlKey } from '@/lib/job';
import { lastActivityAt, safePostingUrl } from '@/lib/list-view';
import { addApplication, deleteApplication, id, undoApplication, undoStatus, updateApplication } from '@/lib/store';
import { norm } from '@/lib/text';

interface Draft {
  url: string;
  company: string;
  title: string;
  location: string;
  status: Status;
  appliedDate: string;
  notes: string;
  source: string;
}

const toDateInput = (t?: number) => {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Noon local time, so the date doesn't slip a day across time zones. */
const fromDateInput = (s: string) => (s ? new Date(`${s}T12:00:00`).getTime() : undefined);

function draftOf(app: Application | null): Draft {
  return {
    url: app?.url ?? '',
    company: app?.company ?? '',
    title: app?.title ?? '',
    location: app?.location ?? '',
    status: app?.status ?? 'applied',
    appliedDate: toDateInput(app?.appliedAt ?? (app ? undefined : Date.now())),
    notes: app?.notes ?? '',
    source: app?.source ?? '',
  };
}

export function AppDrawer({ app, others, onClose, onStatusChanged, onNoticed }: {
  app: Application | null;
  /** Every saved job, so an edit can show the one it would duplicate before it saves. */
  others: Application[];
  onClose: () => void;
  /** Called after a save that moved the job, so the page can offer Undo. */
  onStatusChanged?: (app: Application, status: Status) => void;
  /** A plain note for the page's toast, with no Undo of its own. */
  onNoticed?: (text: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(app));
  const [reading, setReading] = useState(false);
  const [urlMessage, setUrlMessage] = useState('');
  const [formMessage, setFormMessage] = useState('');
  // The saved job this edit would sit beside, shown once and saved through on the next press.
  const [duplicate, setDuplicate] = useState<Application | null>(null);
  const [copied, setCopied] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  // The parent passes a new function on every render; the effect below must run once per open.
  const close = useRef(onClose);
  close.current = onClose;
  const isNew = !app;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.querySelector<HTMLElement>('input, textarea')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab' || !panel.current) return;
      // The drawer is modal: Tab cycles inside it instead of reaching the page behind.
      const stops = [...panel.current.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea')].filter((el) => !el.hasAttribute('disabled'));
      const [first, last] = [stops[0], stops[stops.length - 1]];
      if (!first || !last) return;
      const wrapTo = e.shiftKey && document.activeElement === first ? last : !e.shiftKey && document.activeElement === last ? first : null;
      if (!wrapTo) return;
      e.preventDefault();
      wrapTo.focus();
    };
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('keydown', onKey);
      // Closing returns to the card or button that opened it, if it is still on the page.
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDuplicate(null);
    setDraft((d) => ({ ...d, [key]: value }));
  };
  const postingUrl = safePostingUrl(draft.url);

  /** Another saved job with the same company and role, normalised; empty halves never match. */
  function sameRole(): Application | undefined {
    const company = norm(draft.company.trim());
    const title = norm(draft.title.trim());
    if (!company || !title) return undefined;
    return others.find((other) => other.id !== app?.id
      && norm(other.company) === company && norm(other.title) === title);
  }

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyPosting() {
    if (!postingUrl) return;
    try {
      await navigator.clipboard.writeText(postingUrl);
      setUrlMessage('');
      setCopied(true);
    } catch {
      setCopied(false);
      setUrlMessage('Couldn’t copy the link. Open it and copy from the address bar.');
    }
  }

  async function readLink() {
    setUrlMessage('');
    let url: URL;
    try {
      url = new URL(draft.url.trim());
    } catch {
      setUrlMessage('That doesn’t look like a full link. Paste it including https://');
      return;
    }
    setReading(true);
    try {
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) throw new Error(String(res.status));
      const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
      const job = extractJob(doc, url.href);
      setDraft((d) => ({
        ...d,
        company: job.company || d.company,
        title: job.title || d.title,
        location: job.location || d.location,
        source: job.source,
      }));
      setUrlMessage(job.title ? 'Filled in from the posting. Check it before saving.' : 'The page didn’t say much. Fill in the rest yourself.');
    } catch {
      setUrlMessage('Couldn’t load that page. Fill in the details yourself.');
    } finally {
      setReading(false);
    }
  }

  async function save() {
    const appliedAt = fromDateInput(draft.appliedDate);
    const fields = {
      url: draft.url.trim(),
      urlKey: draft.url.trim() ? urlKey(draft.url.trim()) : '',
      company: draft.company.trim(),
      title: draft.title.trim(),
      location: draft.location.trim(),
      status: draft.status,
      notes: draft.notes,
      source: draft.source,
      // Not sent yet means no applied date, or it would count toward this week's tally.
      appliedAt: draft.status === 'saved' || draft.status === 'filled' ? undefined : appliedAt,
    };
    if (app) {
      const twin = sameRole();
      if (twin && !duplicate) {
        setDuplicate(twin);
        return;
      }
      await updateApplication(app.id, fields);
      if (app.status !== draft.status) onStatusChanged?.(app, draft.status);
      onClose();
      return;
    }
    if (!fields.company && !fields.title) {
      setFormMessage('Add at least a company or a role.');
      return;
    }
    const now = Date.now();
    const newId = id();
    const saved = await addApplication({
      id: newId, ...fields, createdAt: now, updatedAt: now, history: [{ status: fields.status, at: now }],
    });
    if (saved.id !== newId) {
      setFormMessage(`You already track this job (${STATUS_LABEL[saved.status]}). Search for ${saved.company} to open it.`);
      return;
    }
    onClose();
  }

  async function remove() {
    if (!app || !confirm(`Delete ${app.title || 'this job'} at ${app.company}? This can’t be undone.`)) return;
    await deleteApplication(app.id);
    onClose();
  }

  const lastChange = app ? undoStatus(app) : undefined;

  /** Takes back the latest status change, whichever surface it was made on. */
  async function takeBack() {
    if (!app || !lastChange) return;
    try {
      const undone = await undoApplication(app.id);
      if (!undone) return;
      onNoticed?.(`${app.company || app.title || 'The job'} is back in ${STATUS_LABEL[undone.status]}.`);
      onClose();
    } catch {
      setFormMessage('That change wasn’t taken back. Try again.');
    }
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" ref={panel}>
        <div className="drawer-head">
          <div>
            <h2 id="drawer-title">{isNew ? 'Add a job' : draft.company || 'Job'}</h2>
            {!isNew && draft.location && <p className="muted small">{draft.location}</p>}
          </div>
          <button className="btn quiet" type="button" onClick={onClose}>
            Close
          </button>
        </div>
        <form
          className="drawer-body"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="field">
            <span>Link to the posting</span>
            <div className="row">
              <input type="url" value={draft.url} placeholder="https://"
                onChange={(e) => {
                  set('url', e.target.value);
                  setUrlMessage('');
                  setCopied(false);
                }} />
              <button className="btn" type="button" onClick={readLink} disabled={!draft.url || reading}>
                {reading ? 'Reading…' : 'Read details'}
              </button>
            </div>
          </label>
          {postingUrl && (
            <div className="actions">
              <a className="btn" href={postingUrl} target="_blank" rel="noreferrer noopener">
                Open posting
              </a>
              <button className="btn" type="button" onClick={() => void copyPosting()}>
                {copied ? 'Copied' : 'Copy URL'}
              </button>
            </div>
          )}
          {urlMessage && (
            <p className="form-message" role="status">
              {urlMessage}
            </p>
          )}
          <label className="field">
            <span>Company</span>
            <input type="text" value={draft.company} onChange={(e) => set('company', e.target.value)} />
          </label>
          <label className="field">
            <span>Role</span>
            <input type="text" value={draft.title} onChange={(e) => set('title', e.target.value)} />
          </label>
          <label className="field">
            <span>Location</span>
            <input type="text" value={draft.location} onChange={(e) => set('location', e.target.value)} />
          </label>
          <div className="row">
            <label className="field">
              <span>Status</span>
              <select value={draft.status} onChange={(e) => set('status', e.target.value as Status)}>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Applied on</span>
              <input type="date" min="2000-01-01" value={draft.appliedDate} onChange={(e) => set('appliedDate', e.target.value)} />
            </label>
          </div>
          <label className="field">
            <span>Notes</span>
            <textarea
              rows={5}
              value={draft.notes}
              onChange={(e) => set('notes', e.target.value)}
              placeholder="Recruiter name, salary range, follow-up dates"
            />
          </label>

          {duplicate && (
            <p className="form-message" role="alert">
              You already track {duplicate.company} — {duplicate.title} ({STATUS_LABEL[duplicate.status]}).
              Saving would track it twice. Change the company or role, or press Save anyway.
            </p>
          )}

          {formMessage && (
            <p className="form-message" role="status">
              {formMessage}
            </p>
          )}

          <div className="drawer-actions">
            <button className="btn primary" type="submit">
              {isNew ? 'Add job' : duplicate ? 'Save anyway' : 'Save changes'}
            </button>
            {app && (
              <button className="btn quiet danger" type="button" onClick={remove}>
                Delete
              </button>
            )}
          </div>

          {app && app.history.length > 0 && (
            <section className="history">
              <h3>History</h3>
              {lastChange && (
                <p className="hint">
                  The last change moved this job to {STATUS_LABEL[app.status]}.{' '}
                  <button type="button" className="btn quiet" onClick={() => void takeBack()}>
                    Undo, back to {STATUS_LABEL[lastChange]}
                  </button>
                </p>
              )}
              <ol>
                {[...app.history].reverse().map((h, i) => (
                  <li key={i}>
                    <span>{STATUS_LABEL[h.status]}</span>
                    <time className="muted">{new Date(h.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {app && (
            <p className="hint">
              Last activity {relativeDay(lastActivityAt(app) ?? app.createdAt).toLowerCase()}. It changes when you save this
              job or move it to another status here. Email replies aren’t kept in this browser, so they don’t count.
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
