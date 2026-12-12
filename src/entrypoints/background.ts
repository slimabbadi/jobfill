import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { backupFileName, backupJson } from '@/lib/backup';
import { getApplications, getSettings } from '@/lib/store';
import type { AnswerEdit, ApplicationEdit, Backup } from '@/lib/store';
import { isStale } from '@/lib/dates';
import type { Settings } from '@/lib/types';
import {
  configureSync, editLocalAnswer, editLocalApplication, getSyncStatus, kickSync, pauseSync, restoreLocalBackup,
  serverLink, SYNC_ALARM, SYNC_RETRY, testConnection, updateLocalProfile,
  updateLocalSettings,
} from '@/lib/sync-client';

const BACKUP_ALARM = 'weekly-backup';

type BackgroundMessage =
  | { type: 'open-dashboard'; tab?: string }
  | { type: 'panel-script' }
  | { type: 'edit-application'; edit: ApplicationEdit }
  | { type: 'update-profile'; fields: unknown }
  | { type: 'edit-answer'; edit: AnswerEdit }
  | { type: 'update-settings'; patch: Partial<Settings> }
  | { type: 'restore-backup'; data: Backup }
  | { type: 'sync-open' | 'sync-status' | 'sync-pause' }
  | { type: 'sync-test' | 'sync-enable'; url: string; token: string };

/** Runs work for an event listener that nobody awaits, so a failure is logged here instead of going unhandled. */
function launch(work: () => Promise<unknown>): void {
  work().catch((error) => console.error('Jobfill background task failed:', error));
}

async function startSync() {
  if (!(await browser.alarms.get(SYNC_ALARM))) {
    await browser.alarms.create(SYNC_ALARM, { periodInMinutes: 5 });
  }
  await kickSync();
}

async function syncSettings(action: () => Promise<void>) {
  try {
    await action();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Sync settings couldn’t be updated.' };
  }
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Extension storage disappears with the extension, so a weekly copy goes to
 * Downloads/jobfill-backups. Service workers can't make blob URLs; a data URL works.
 */
async function backupIfDue() {
  const settings = await getSettings();
  if (!settings.autoBackup || !isStale(settings.lastBackupAt)) return;
  if (!(await getApplications()).length) return;
  await browser.downloads.download({
    url: `data:application/json;base64,${toBase64(await backupJson())}`,
    filename: `jobfill-backups/${backupFileName()}`,
    conflictAction: 'uniquify',
    saveAs: false,
  });
  await updateLocalSettings({ lastBackupAt: Date.now() });
}

/** With sync on, the web app's board is the dashboard. Profile and the other extension-only tabs stay here. */
async function openDashboard(tab?: string) {
  const board = tab ? undefined : serverLink(await getSyncStatus(), '/board');
  await browser.tabs.create({ url: board ?? browser.runtime.getURL(`/dashboard.html#${tab ?? ''}`) });
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(({ reason }) => launch(async () => {
    await browser.alarms.create(BACKUP_ALARM, { periodInMinutes: 6 * 60, delayInMinutes: 1 });
    if (reason === 'install') await browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html#profile') });
    await startSync();
  }));

  browser.runtime.onStartup.addListener(() => launch(startSync));

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === BACKUP_ALARM) launch(backupIfDue);
    if (alarm.name === SYNC_ALARM || alarm.name === SYNC_RETRY) launch(kickSync);
  });

  browser.commands.onCommand.addListener((command) => launch(async () => {
    if (command !== 'fill-form' || !(await getSettings()).enabled) return;
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    // eslint-disable-next-line no-restricted-syntax -- a tab without the content script (browser pages, not reloaded since install) rejects; there is nothing to fill
    if (tab?.id != null) await browser.tabs.sendMessage(tab.id, { type: 'fill' }).catch(() => undefined);
  }));

  // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the polyfilled browser replies with the promise this listener returns
  browser.runtime.onMessage.addListener((raw: unknown, sender) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return undefined;
    const msg = raw as BackgroundMessage;
    if (msg.type === 'open-dashboard') launch(() => openDashboard(msg.tab));
    // The page's filler asks for the panel only when it is opened; the panel's DOM and
    // styles are a separate content script, so pages that never open it never load them.
    if (msg.type === 'panel-script') {
      if (sender.tab?.id == null || (sender.frameId ?? 0) !== 0) return false;
      return browser.scripting.executeScript({
        target: { tabId: sender.tab.id, frameIds: [0] },
        files: ['/content-scripts/panel.js'],
      }).then((results) => results.some((result) => result.result === true));
    }
    if (msg.type === 'edit-application') return editLocalApplication(msg.edit);
    if (msg.type === 'update-profile') return updateLocalProfile(msg.fields);
    if (msg.type === 'edit-answer') return editLocalAnswer(msg.edit);
    // Settings change only from the extension's own pages: the popup and the dashboard.
    if (!sender.url?.startsWith(browser.runtime.getURL('/'))) return undefined;
    if (msg.type === 'update-settings') return updateLocalSettings(msg.patch);
    if (sender.url?.split('#')[0] !== browser.runtime.getURL('/dashboard.html')) return undefined;
    switch (msg.type) {
      case 'restore-backup': return restoreLocalBackup(msg.data);
      case 'sync-open': return startSync();
      case 'sync-status': return getSyncStatus();
      case 'sync-test': return syncSettings(() => testConnection(msg.url, msg.token));
      case 'sync-enable': return syncSettings(() => configureSync(msg.url, msg.token));
      case 'sync-pause': return syncSettings(pauseSync);
    }
    return undefined;
  });
});
