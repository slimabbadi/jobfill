import type { CSSProperties } from 'react';
import { useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import type { Application, Status } from '@/lib/types';
import { STATUS_LABEL, STATUSES } from '@/lib/types';
import { relativeDay, sentSince, startOfDay, startOfWeek } from '@/lib/dates';
import { updateApplication } from '@/lib/store';
import { isUnreachable, serverLink } from '@/lib/sync-client';
import type { SyncStatus } from '@/lib/sync-client';
import { norm } from '@/lib/text';
import { PickBox } from '@/ui/Bulk';
import { statusColor } from '@/ui/status';
import { useSelection } from '@/ui/useSelection';
import type { Selection } from '@/ui/useSelection';
import type { StoreData } from '@/ui/useStore';
import { AppDrawer } from './AppDrawer';
import { ApplicationsBulk } from './ApplicationsBulk';

type View = 'board' | 'list';

function matches(a: Application, q: string): boolean {
  if (!q) return true;
  return norm(`${a.company} ${a.title} ${a.location} ${a.source} ${a.notes}`).includes(q);
}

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
  const [query, setQuery] = useState('');
  const [view, setView] = useState<View>(() => (localStorage.getItem('jobfill:view') as View) || 'board');
  const [openId, setOpenId] = useState<string | 'new' | null>(null);

  const week = sentSince(applications, startOfWeek());
  const today = sentSince(applications, startOfDay());

  const visible = useMemo(() => {
    const q = norm(query);
    return applications.filter((a) => matches(a, q)).sort((a, b) => sortKey(b) - sortKey(a));
  }, [applications, query]);

  // Only the list has checkboxes, and only the jobs the search shows can be picked.
  const listed = useMemo(() => (view === 'list' ? visible.map((a) => a.id) : []), [view, visible]);
  const picks = useSelection('applications', listed);

  const switchView = (v: View) => {
    setView(v);
    localStorage.setItem('jobfill:view', v);
  };

  const open = openId === 'new' ? null : applications.find((a) => a.id === openId);

  const serverOn = !!sync && !!serverLink(sync, '/board');
  // Collapsed while sync is on, unless the server can't be reached. A choice made by the reader wins.
  const unreachable = !!sync && isUnreachable(sync);
  const [picked, setPicked] = useState<boolean>();
  const expanded = picked ?? unreachable;

  const list = (
    <>
      <div className="toolbar">
        <input
          type="search"
          placeholder="Search company, role, notes"
          aria-label="Search applications"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="segmented" role="group" aria-label="View">
          {(['board', 'list'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => switchView(v)}>
              {v === 'board' ? 'Board' : 'List'}
            </button>
          ))}
        </div>
        <button className={serverOn ? 'btn' : 'btn primary'} type="button" onClick={() => setOpenId('new')}>
          Add job
        </button>
      </div>

      {applications.length === 0 ? (
        <div className="empty">
          <h2>No applications yet</h2>
          <p className="muted">
            Open a job application and click <strong>Fill application</strong> at the bottom right of the page. When you
            submit, Jobfill logs it here. You can also add a job by its link.
          </p>
          <button className="btn" type="button" onClick={() => setOpenId('new')}>
            Add a job by link
          </button>
        </div>
      ) : view === 'board' ? (
        <Board apps={visible} onOpen={setOpenId} />
      ) : (
        <List apps={visible} onOpen={setOpenId} picks={picks} />
      )}
      <ApplicationsBulk apps={applications} picks={picks} total={listed.length} />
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

      {(openId === 'new' || open) && <AppDrawer key={openId} app={open ?? null} onClose={() => setOpenId(null)} />}
    </>
  );
}

function Board({ apps, onOpen }: { apps: Application[]; onOpen: (id: string) => void }) {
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
              if (id) void updateApplication(id, { status });
            }}
          >
            <h2 className="column-head">
              <span className="dot" style={{ background: statusColor(status) }} />
              {STATUS_LABEL[status]}
              <span className="count">{column.length}</span>
            </h2>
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
                    <span className="card-company">{a.company || 'Unknown company'}</span>
                    <span className="card-title">{a.title || 'Untitled role'}</span>
                    <span className="card-meta">
                      {relativeDay(a.appliedAt ?? a.createdAt)}
                      {a.source ? `, ${a.source}` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function List({ apps, onOpen, picks }: { apps: Application[]; onOpen: (id: string) => void; picks: Selection }) {
  const all = apps.length > 0 && picks.count === apps.length;
  return (
    <div className="table-wrap" onKeyDown={picks.onKeyDown}>
      <table className="table">
        <thead>
          <tr>
            <th className="pick-col">
              <PickBox checked={all} partly={picks.count > 0} label="Select all shown jobs" onPick={() => (all ? picks.clear() : picks.selectAll())} />
            </th>
            <th>Company</th>
            <th>Role</th>
            <th>Status</th>
            <th>Applied</th>
            <th>Source</th>
            <th>
              <span className="sr-only">Posting</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {apps.map((a) => (
            <tr key={a.id} data-selected={picks.has(a.id) || undefined}>
              <td className="pick-col">
                <PickBox checked={picks.has(a.id)} label={`Select ${a.company || a.title || 'job'}`} onPick={(range) => picks.toggle(a.id, range)} />
              </td>
              <td>
                <button type="button" className="linklike" onClick={() => onOpen(a.id)}>
                  {a.company || 'Unknown company'}
                </button>
              </td>
              <td>{a.title}</td>
              <td>
                <span className="status-select" style={{ '--s': statusColor(a.status) } as CSSProperties}>
                  <select
                    aria-label={`Status for ${a.company}`}
                    value={a.status}
                    onChange={(e) => void updateApplication(a.id, { status: e.target.value as Status })}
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
              <td>{a.source}</td>
              <td>
                {a.url && (
                  <a href={a.url} target="_blank" rel="noreferrer">
                    Posting
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
