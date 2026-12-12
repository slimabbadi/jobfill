import type { CSSProperties } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import type { Application, Status } from '@/lib/types';
import { STATUS_LABEL, STATUSES } from '@/lib/types';
import { relativeDay, sentSince, startOfDay, startOfWeek } from '@/lib/dates';
import { updateApplication, undoApplication } from '@/lib/store';
import { applicationsCsv, downloadText } from '@/lib/backup';
import { isUnreachable, serverLink } from '@/lib/sync-status';
import type { SyncStatus } from '@/lib/sync-status';
import {
  JOB_SORTS, describeFilters, filterItems, hasFilters, lastActivityAt, safePostingUrl, sortItems, sourceLabel,
} from '@/lib/list-view';
import { Highlight, ListControls, listOptions } from '@/ui/ListControls';
import { useListView } from './useListView';
import { PickBox } from '@/ui/Bulk';
import { statusColor } from '@/ui/status';
import { useSelection } from '@/ui/useSelection';
import type { Selection } from '@/ui/useSelection';
import type { StoreData } from '@/ui/useStore';
import { AppDrawer } from './AppDrawer';
import { ApplicationsBulk } from './ApplicationsBulk';

type View = 'board' | 'list';

const sortKey = (a: Application) => a.appliedAt ?? a.updatedAt;

/** With sync on, the web app is the dashboard for jobs; the local list below is the offline fallback. */
function ServerJobs({ sync }: { sync: SyncStatus }) {
  const board = serverLink(sync, '/board');
  const today = serverLink(sync, '/');
  if (!board || !today) return null;
  return (
    <section className="setting" aria-labelledby="server-jobs-h">
      <div className="setting-body">
        <h2 id="server-jobs-h">Your jobs live on your Jobfill server</h2>
        <p>Track, move and review them there. This browser keeps a copy that works offline.</p>
      </div>
      <div className="setting-foot">
        <button className="btn quiet" type="button" onClick={() => void browser.tabs.create({ url: today })}>
          Open Today
        </button>
        <button className="btn primary" type="button" onClick={() => void browser.tabs.create({ url: board })}>
          Open jobs board
        </button>
      </div>
    </section>
  );
}

export function Applications({ data, sync }: { data: StoreData; sync?: SyncStatus }) {
  const { applications, settings } = data;
  const { view: filters, update, failed } = useListView('applications');
  const [view, setView] = useState<View>(() => (localStorage.getItem('jobfill:view') as View) || 'board');
  const [openId, setOpenId] = useState<string | 'new' | null>(null);
  const [exported, setExported] = useState('');
  // The latest status change in this browser, with the Undo the change made here can offer.
  const [notice, setNotice] = useState<{ text: string; undo?: () => Promise<void>; failed?: boolean } | null>(null);
  const [undoing, setUndoing] = useState(false);

  const week = sentSince(applications, startOfWeek());
  const today = sentSince(applications, startOfDay());

  const visible = useMemo(() => {
    const rows = filterItems(applications, filters);
    return filters.sort ? sortItems(rows, filters.sort) : rows.sort((a, b) => sortKey(b) - sortKey(a));
  }, [applications, filters]);

  const serverOn = !!sync && !!serverLink(sync, '/board');
  const unreachable = !!sync && isUnreachable(sync);
  const [picked, setPicked] = useState<boolean>();
  const expanded = picked ?? unreachable;
  const listed = useMemo(() => view === 'list' && (!serverOn || expanded) ? visible.map((a) => a.id) : [],
    [view, visible, serverOn, expanded]);
  const picks = useSelection('applications', listed);

  const switchView = (v: View) => {
    setView(v);
    localStorage.setItem('jobfill:view', v);
  };

  const open = openId === 'new' ? null : applications.find((a) => a.id === openId);

  // A new filter makes the old export note misleading.
  useEffect(() => setExported(''), [filters]);

  useEffect(() => {
    // A failure stays until it is dismissed, so it can't vanish before it is read.
    if (!notice || notice.failed) return;
    const timer = setTimeout(() => setNotice(null), 10_000);
    return () => clearTimeout(timer);
  }, [notice]);

  const nameOf = (app: Application) => app.company || app.title || 'The job';

  /** Saves a status change made in the list or on the board, and offers the change to be taken back. */
  async function changeStatus(app: Application, status: Status) {
    if (app.status === status) return;
    try {
      await updateApplication(app.id, { status });
      announce(app, status);
    } catch {
      setNotice({ text: 'That status didn’t save. Check your browser and try again.', failed: true });
    }
  }

  /** The toast for a change that has already been saved, wherever it was made. */
  function announce(app: Application, status: Status) {
    const name = nameOf(app);
    setNotice({
      text: `${name} moved to ${STATUS_LABEL[status]}.`,
      undo: async () => {
        setUndoing(true);
        try {
          const back = await undoApplication({ id: app.id, expected: status });
          setNotice({
            text: back
              ? `${name} is back in ${STATUS_LABEL[back.status]}.`
              : 'That change can’t be undone any more: the status has moved on since.',
            failed: !back,
          });
        } catch {
          setNotice({ text: 'That change wasn’t taken back. Try again.', failed: true });
        } finally {
          setUndoing(false);
        }
      },
    });
  }

  function exportCsv() {
    const summary = describeFilters(filters);
    const rows = visible;
    downloadText(
      applicationsCsv(rows),
      hasFilters(filters) ? 'jobfill-applications-filtered.csv' : 'jobfill-applications.csv',
      'text/csv',
    );
    setExported(`Exported ${rows.length} ${rows.length === 1 ? 'application' : 'applications'}${summary ? ` matching ${summary}` : ''}.`);
  }

  const list = (
    <>
      <ListControls label="Search applications" placeholder="Search company, role, location, URL" view={filters} update={update}
        count={visible.length} total={applications.length} noun="applications" dates={['applied', 'activity']}
        statuses={STATUSES} sources={listOptions(applications.map((a) => sourceLabel(a.source)))}
        companies={listOptions(applications.map((a) => a.company))} sorts={JOB_SORTS}
        defaultSort="Recent applications" flags={['unnamed']}>
        <div className="toolbar-actions">
          <div className="segmented" role="group" aria-label="View">
            {(['board', 'list'] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => switchView(v)}>
                {v === 'board' ? 'Board' : 'List'}
              </button>
            ))}
          </div>
          <button className="btn" type="button" disabled={!visible.length} onClick={exportCsv}
            title="Download the applications shown here as a spreadsheet (CSV)">
            Export CSV
          </button>
          <button className={serverOn ? 'btn' : 'btn primary'} type="button" onClick={() => setOpenId('new')}>
            Add job
          </button>
        </div>
      </ListControls>
      {applications.length > 0 && (
        <p className="hint">
          Last activity is when you last saved or moved a job in this browser. Email replies aren’t kept here, so they don’t count.
        </p>
      )}
      {exported && <p className="form-message" role="status">{exported}</p>}
      {failed && <p className="problem" role="status">Couldn’t save your list settings in this browser.</p>}

      {applications.length === 0 ? (
        <div className="empty">
          <h2>No applications yet</h2>
          <p className="muted">
            {!Object.values(data.profile).some((value) => value.trim()) && (
              <><a href="#profile">Set up your profile</a> to fill forms faster. </>
            )}
            Click <strong>Fill application</strong> on a job site. When you submit, Jobfill logs the application here.
          </p>
          <button className="btn" type="button" onClick={() => setOpenId('new')}>
            Add a job by link
          </button>
        </div>
      ) : visible.length === 0 ? null : view === 'board' ? (
        <Board query={filters.query} filtered={hasFilters(filters)} apps={visible} onOpen={setOpenId} onChange={changeStatus} />
      ) : (
        <List query={filters.query} apps={visible} onOpen={setOpenId} picks={picks} onChange={changeStatus} />
      )}
      <ApplicationsBulk apps={applications} picks={picks} total={listed.length} onNotice={setNotice} />
      <div role="status" className="toast-area">
        {notice && (
          <div className="toast">
            {notice.text}
            {notice.undo && (
              <button
                type="button"
                disabled={undoing}
                onClick={async () => {
                  const undo = notice.undo;
                  setNotice(null);
                  try {
                    await undo?.();
                  } catch {
                    setNotice({ text: 'That change wasn’t taken back. Try again.', failed: true });
                  }
                }}
              >
                {undoing ? 'Undoing…' : 'Undo'}
              </button>
            )}
            {notice.failed && (
              <button type="button" onClick={() => setNotice(null)}>Dismiss</button>
            )}
          </div>
        )}
      </div>
    </>
  );

  return (
    <>
      <header className="week">
        <div>
          <h1>Applications</h1>
          <p className="muted">
            {applications.length
              ? `${applications.length} tracked, ${sentSince(applications, 0)} sent in total.`
              : 'Applications you submit show up here on their own.'}
          </p>
        </div>
        <dl className="stats">
          <div className="stat">
            <dt>Sent this week</dt>
            <dd>{week}</dd>
          </div>
          <div className="stat">
            <dt>Today</dt>
            <dd>
              {today}
              <span>of {settings.dailyGoal}</span>
            </dd>
          </div>
        </dl>
      </header>

      {serverOn && sync ? (
        <>
          <ServerJobs sync={sync} />
          <details
            className="local-jobs"
            open={expanded}
            onToggle={(e) => {
              if (e.currentTarget.open !== expanded) setPicked(e.currentTarget.open);
            }}
          >
            <summary>Jobs saved in this browser</summary>
            <div className="local-jobs-body">
              {unreachable && (
                <p className="hint" role="status">
                  Couldn’t reach your server, so this is the copy saved in this browser.
                </p>
              )}
              {list}
            </div>
          </details>
        </>
      ) : (
        list
      )}

      {(openId === 'new' || open) && (
        <AppDrawer
          key={openId}
          app={open ?? null}
          others={applications}
          onClose={() => setOpenId(null)}
          onStatusChanged={announce}
        />
      )}
    </>
  );
}

function Board({ apps, onOpen, onChange, query, filtered }: {
  query: string;
  filtered: boolean;
  apps: Application[];
  onOpen: (id: string) => void;
  onChange: (app: Application, status: Status) => Promise<void>;
}) {
  const [over, setOver] = useState<Status | null>(null);
  return (
    <div className="board">
      {STATUSES.map((status) => {
        const column = apps.filter((a) => a.status === status);
        return (
          <section
            key={status}
            className="column"
            data-over={over === status || undefined}
            aria-label={STATUS_LABEL[status]}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(status);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              setOver(null);
              const id = e.dataTransfer.getData('text/plain');
              const dragged = apps.find((a) => a.id === id);
              if (dragged) void onChange(dragged, status);
            }}
          >
            <h2 className="column-head">
              <span className="dot" style={{ background: statusColor(status) }} />
              {STATUS_LABEL[status]}
              <span className="count">{column.length}</span>
            </h2>
            {column.length === 0 ? (
              <p className="column-empty">{filtered ? 'No matches.' : 'Nothing here yet.'}</p>
            ) : (
              <ul>
                {column.map((a) => (
                  <li key={a.id}>
                    <button
                      type="button"
                      className="card"
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData('text/plain', a.id)}
                      onClick={() => onOpen(a.id)}
                    >
                      <span className="card-company"><Highlight text={a.company || 'Unknown company'} query={query} /></span>
                      <span className="card-title"><Highlight text={a.title || 'Untitled role'} query={query} /></span>
                      {(a.location || a.source) && (
                        <span className="card-meta">
                          <Highlight text={[a.location, a.source].filter(Boolean).join(', ')} query={query} />
                        </span>
                      )}
                      <span className="card-when">
                        last activity {relativeDay(lastActivityAt(a) ?? a.createdAt).toLowerCase()}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function List({ apps, onOpen, picks, query, onChange }: {
  query: string;
  apps: Application[];
  onOpen: (id: string) => void;
  picks: Selection;
  onChange: (app: Application, status: Status) => Promise<void>;
}) {
  const all = apps.length > 0 && picks.count === apps.length;
  const [copied, setCopied] = useState('');
  const [copyFailed, setCopyFailed] = useState('');

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy(id: string, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopyFailed('');
      setCopied(id);
    } catch {
      setCopied('');
      setCopyFailed(id);
    }
  }

  return (
    <div className="table-wrap" onKeyDown={picks.onKeyDown}>
      <p className="sr-only" role="status">
        {copied ? 'Copied posting URL.' : copyFailed ? 'Couldn’t copy the posting URL.' : ''}
      </p>
      <table className="table">
        <thead>
          <tr>
            <th className="pick-col">
              <PickBox checked={all} partly={picks.count > 0} label="Select all shown jobs" onPick={() => (all ? picks.clear() : picks.selectAll())} />
            </th>
            <th>Company</th>
            <th>Role</th>
            <th>Location</th>
            <th>Status</th>
            <th>Applied</th>
            <th>Last activity</th>
            <th>Source</th>
            <th>Posting</th>
          </tr>
        </thead>
        <tbody>
          {apps.map((a) => {
            const url = safePostingUrl(a.url);
            const label = a.company || a.title || 'this job';
            return (
              <tr key={a.id} data-selected={picks.has(a.id) || undefined}>
                <td className="pick-col">
                  <PickBox checked={picks.has(a.id)} label={`Select ${label}`} onPick={(range) => picks.toggle(a.id, range)} />
                </td>
                <td>
                  <button type="button" className="linklike" onClick={() => onOpen(a.id)}>
                    <Highlight text={a.company || 'Unknown company'} query={query} />
                  </button>
                </td>
                <td><Highlight text={a.title} query={query} /></td>
                <td><Highlight text={a.location} query={query} /></td>
                <td>
                  <span className="status-select" style={{ '--s': statusColor(a.status) } as CSSProperties}>
                    <select
                      aria-label={`Status for ${a.company}`}
                      value={a.status}
                      onChange={(e) => void onChange(a, e.target.value as Status)}
                    >
                      {STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {STATUS_LABEL[s]}
                        </option>
                      ))}
                    </select>
                  </span>
                </td>
                <td className="nowrap">{a.appliedAt ? relativeDay(a.appliedAt) : ''}</td>
                <td className="nowrap">{relativeDay(lastActivityAt(a) ?? a.createdAt)}</td>
                <td>{a.source}</td>
                <td className="nowrap">
                  {url && (
                    <span className="row-actions">
                      <a href={url} target="_blank" rel="noreferrer noopener" aria-label={`Open posting for ${label}`}>
                        Open
                      </a>
                      <button type="button" className="linklike" onClick={() => void copy(a.id, url)}
                        aria-label={`Copy posting URL for ${label}`}>
                        {copied === a.id ? 'Copied' : copyFailed === a.id ? 'Copy failed' : 'Copy'}
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
