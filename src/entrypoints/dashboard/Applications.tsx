import type { CSSProperties } from 'react';
import { useMemo, useState } from 'react';
import { browser } from 'wxt/browser';
import type { Application, Status } from '@/lib/types';
import { STATUS_LABEL, STATUSES } from '@/lib/types';
import { relativeDay, sentSince, startOfDay, startOfWeek } from '@/lib/dates';
import { updateApplication } from '@/lib/store';
import { isUnreachable, serverLink } from '@/lib/sync-status';
import type { SyncStatus } from '@/lib/sync-status';
import { JOB_SORTS, filterItems, sortItems, sourceLabel } from '@/lib/list-view';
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

  const list = (
    <>
      <ListControls label="Search applications" placeholder="Search company, role, notes" view={filters} update={update}
        count={visible.length} total={applications.length} noun="applications" dates={['applied', 'activity']}
        statuses={STATUSES} sources={listOptions(applications.map((a) => sourceLabel(a.source)))}
        companies={listOptions(applications.map((a) => a.company))} sorts={JOB_SORTS}
        defaultSort="Recent applications" flags={['unnamed']}>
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
      </ListControls>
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
        <Board query={filters.query} apps={visible} onOpen={setOpenId} />
      ) : (
        <List query={filters.query} apps={visible} onOpen={setOpenId} picks={picks} />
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

function Board({ apps, onOpen, query }: { query: string; apps: Application[]; onOpen: (id: string) => void }) {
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
                    <span className="card-company"><Highlight text={a.company || 'Unknown company'} query={query} /></span>
                    <span className="card-title"><Highlight text={a.title || 'Untitled role'} query={query} /></span>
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

function List({ apps, onOpen, picks, query }: { query: string; apps: Application[]; onOpen: (id: string) => void; picks: Selection }) {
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
                  <Highlight text={a.company || 'Unknown company'} query={query} />
                </button>
              </td>
              <td><Highlight text={a.title} query={query} /></td>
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
