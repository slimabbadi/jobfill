import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import type { FillReport, Message, PageInfo } from '@/lib/types';
import { STATUS_LABEL } from '@/lib/types';
import { relativeDay, sentSince, startOfDay, startOfWeek } from '@/lib/dates';
import { useStore } from '@/ui/useStore';
import { Mark } from '@/ui/icons';
import { statusColor } from '@/ui/status';
import { updateSettings } from '@/lib/store';
import { serverJobLink, serverLink } from '@/lib/sync-status';
import { useSyncStatus } from '@/ui/useSyncStatus';

/** The injected panel answers this in the page's top frame. */
const OPEN_PANEL: Message = { type: 'open-panel' };

interface Notice {
  text: string;
  error?: boolean;
}

async function activeTabId(): Promise<number | undefined> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

/** Page messages about the tab itself go to the top frame; a fill has to reach every frame. */
async function send<T>(msg: unknown, frameId?: number): Promise<T | undefined> {
  const tabId = await activeTabId();
  if (tabId == null) return undefined;
  const reply = frameId == null
    ? await browser.tabs.sendMessage(tabId, msg)
    : await browser.tabs.sendMessage(tabId, msg, { frameId });
  return reply as T | undefined;
}
const sendTop = <T,>(msg: unknown) => send<T>(msg, 0);

const openTab = (url: string) => {
  void browser.tabs.create({ url });
  window.close();
};
const openDashboard = (hash = '') => openTab(browser.runtime.getURL(`/dashboard.html#${hash}`));

export function Popup() {
  const data = useStore();
  const sync = useSyncStatus();
  const [page, setPage] = useState<PageInfo | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  // Today's goal is decided once per popup open, from the day it was last shown.
  const [goal, setGoal] = useState<{ count: number; target: number } | null>(null);
  const goalChecked = useRef(false);

  const say = (text: string, error = false) => setNotice({ text, error });

  const loadPage = () =>
    sendTop<PageInfo>({ type: 'page-info' })
      .then((info) => {
        setPage(info ?? null);
        setLoading(false);
      })
      .catch(() => {
        setUnreachable(true);
        setLoading(false);
      });

  useEffect(() => {
    void loadPage();
  }, []);

  // At most once per local day, and only when the owner left the prompt on. Recording the day as
  // seen means dismissing it early or reopening the popup later the same day keeps it hidden.
  useEffect(() => {
    if (!data || goalChecked.current) return;
    goalChecked.current = true;
    const day = startOfDay();
    if (!data.settings.dailyGoalPrompt || data.settings.dailyGoal <= 0 || data.settings.lastGoalSeen === day) return;
    setGoal({ count: sentSince(data.applications, day), target: data.settings.dailyGoal });
    void updateSettings({ lastGoalSeen: day }).catch((error) => {
      console.error('Jobfill: couldn’t record that today’s goal was shown', error);
    });
  }, [data]);

  async function fill() {
    setBusy(true);
    setNotice(null);
    try {
      const report = await send<FillReport>({ type: 'fill' });
      if (!report) say('No application form found on this page.');
      else say(`Filled ${report.filled} fields.${report.needsYou ? ` ${report.needsYou} required ones need you.` : ''}`);
    } catch {
      say('No application form found on this page. If you just installed Jobfill, reload the page.');
    } finally {
      setBusy(false);
      void loadPage();
    }
  }

  async function act(type: 'mark-applied' | 'save-job', done: string) {
    setNotice(null);
    try {
      await sendTop({ type });
      say(done);
      void loadPage();
    } catch {
      say('Couldn’t read this page. Reload it and try again.', true);
    }
  }

  /** Opens the field-by-field panel on the page, then gets out of its way. */
  async function openPanel() {
    setOpening(true);
    setNotice(null);
    try {
      const opened = await sendTop<boolean>(OPEN_PANEL);
      if (opened !== true) throw new Error('The page didn’t open the panel.');
      window.close();
    } catch {
      say('Couldn’t open the panel here. Reload this page and try again.', true);
    } finally {
      setOpening(false);
    }
  }

  const enabled = data?.settings.enabled !== false;
  const apps = data?.applications ?? [];
  const existing = page?.existing;
  const boardLink = sync && serverLink(sync, '/board');
  // `existing` was read when the popup opened; sync may have changed the job's id since.
  const synced = existing && apps.find((app) => app.id === existing.id);
  const jobLink = sync && synced && serverJobLink(sync, synced.id);
  const tracked = existing ? `${STATUS_LABEL[existing.status]}${existing.appliedAt ? `, ${relativeDay(existing.appliedAt).toLowerCase()}` : ''}` : '';
  const place = [page?.job.location, page?.job.source].filter(Boolean).join(', ');
  const canAct = !!page && !unreachable;
  const locked = busy || opening;

  return (
    <div className="popup">
      <div className="popup-head">
        <span className="popup-wordmark">
          <Mark />
          Jobfill
        </span>
        <button className="btn quiet" type="button" onClick={() => (boardLink ? openTab(boardLink) : openDashboard())}>
          {boardLink ? 'Open jobs board' : 'Open dashboard'}
        </button>
      </div>

      <div className="popup-body">
        <label className="popup-toggle">
          <span>Fill and track on all sites</span>
          <input type="checkbox" role="switch" checked={data?.settings.enabled ?? true}
            disabled={!data || busy}
            onChange={async (e) => {
              const on = e.target.checked;
              setBusy(true);
              setNotice(null);
              try {
                await updateSettings({ enabled: on });
                say(on ? 'Jobfill is on.' : 'Jobfill is off. Your saved data is kept.');
              } catch {
                say('Could not save the switch. Try again.', true);
              } finally { setBusy(false); }
            }} />
        </label>

        {!enabled && (
          <p className="popup-note" role="status">
            Filling and tracking are paused on every site. Turn Jobfill back on to fill applications and save jobs.
          </p>
        )}

        {enabled && (
          <>
            {goal && (
              <div className="popup-goal" role="status">
                <p>
                  <strong>{goal.count >= goal.target ? 'Daily goal met.' : `${goal.count} of ${goal.target} today.`}</strong>{' '}
                  {goal.count >= goal.target
                    ? `You’ve sent ${goal.count} today.`
                    : `${goal.target - goal.count} ${goal.target - goal.count === 1 ? 'application' : 'applications'} to go.`}
                </p>
                <button className="btn quiet small" type="button" onClick={() => setGoal(null)}>
                  Dismiss
                </button>
              </div>
            )}
            {unreachable ? (
              <div className="popup-job">
                <p className="popup-job-company">Can’t read this page</p>
                <p className="popup-note">
                  Browser pages and the Chrome Web Store are off-limits, so the panel can’t open here. Pages opened
                  before installing Jobfill need a reload.
                </p>
              </div>
            ) : loading ? (
              <p className="popup-note">Looking at this page…</p>
            ) : page ? (
              <div className="popup-job">
                <span className="popup-job-company">{page.job.company || page.job.title || 'This page'}</span>
                {page.job.company && page.job.title && <span className="popup-job-role">{page.job.title}</span>}
                {place && <span className="popup-job-meta">{place}</span>}
                <span className="popup-job-state">
                  {existing ? (
                    <>
                      <span className="dot" style={{ background: statusColor(existing.status) }} />
                      {tracked}
                    </>
                  ) : (
                    <span className="untracked">Not tracked yet</span>
                  )}
                  {jobLink && (
                    <button className="btn quiet small" type="button" onClick={() => openTab(jobLink)}>
                      Open on your server
                    </button>
                  )}
                </span>
              </div>
            ) : (
              <p className="popup-note">No job details on this page. Open the panel to see what Jobfill can fill.</p>
            )}

            <div className="popup-actions">
              <div className="row-main">
                <button className="btn primary" type="button" onClick={fill} disabled={locked || !canAct}>
                  {busy ? 'Filling…' : 'Fill this form'}
                </button>
                <button className="btn" type="button" onClick={openPanel} disabled={locked || !canAct}>
                  {opening ? 'Opening…' : 'Open panel'}
                </button>
              </div>
              <div className="pair">
                <button className="btn" type="button" onClick={() => act('mark-applied', 'Marked as applied.')}
                  disabled={locked || !canAct}>
                  Mark as applied
                </button>
                <button className="btn" type="button" onClick={() => act('save-job', 'Saved for later.')}
                  disabled={locked || !canAct || !!existing}
                  title={existing ? 'This job is already tracked' : undefined}>
                  Save for later
                </button>
              </div>
            </div>
          </>
        )}

        {notice && (
          <p className="popup-message" role={notice.error ? 'alert' : 'status'} data-error={notice.error || undefined}>
            {notice.text}
          </p>
        )}
      </div>

      <div className="popup-foot">
        <span>
          {sentSince(apps, startOfWeek())} sent this week, {sentSince(apps, startOfDay())} today
        </span>
        <button className="btn quiet small" type="button" onClick={() => openDashboard('profile')}>
          Edit profile
        </button>
      </div>
    </div>
  );
}
