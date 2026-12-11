import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { backupFileName, backupJson, markBackedUp } from '@/lib/backup';
import { getApplications, getSettings } from '@/lib/store';
import type { ApplicationEdit, Shape } from '@/lib/store';
import { isStale } from '@/lib/dates';
import {
  configureSync, editLocalApplication, getSyncStatus, kickSync, pauseSync, restoreLocalBackup,
  serverLink, SYNC_ALARM, SYNC_RETRY, testConnection,
} from '@/lib/sync-client';

const BACKUP_ALARM = 'weekly-backup';

type BackgroundMessage =
  | { type: 'open-dashboard'; tab?: string }
  | { type: 'edit-application'; edit: ApplicationEdit }
  | { type: 'restore-backup'; data: Shape }
  | { type: 'sync-open' | 'sync-status' | 'sync-pause' }
  | { type: 'sync-test' | 'sync-enable'; url: string; token: string };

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
  await markBackedUp();
}

/** With sync on, the web app's board is the dashboard. Profile and the other extension-only tabs stay here. */
async function openDashboard(tab?: string) {
  const board = tab ? undefined : serverLink(await getSyncStatus(), '/board');
  await browser.tabs.create({ url: board ?? browser.runtime.getURL(`/dashboard.html#${tab ?? ''}`) });
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(async ({ reason }) => {
    await browser.alarms.create(BACKUP_ALARM, { periodInMinutes: 6 * 60, delayInMinutes: 1 });
    if (reason === 'install') await browser.tabs.create({ url: browser.runtime.getURL('/dashboard.html#profile') });
    await startSync();
  });

  browser.runtime.onStartup.addListener(() => void startSync());

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === BACKUP_ALARM) void backupIfDue();
    if (alarm.name === SYNC_ALARM || alarm.name === SYNC_RETRY) void kickSync();
  });

  browser.commands.onCommand.addListener(async (command) => {
    if (command !== 'fill-form' || !(await getSettings()).enabled) return;
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) browser.tabs.sendMessage(tab.id, { type: 'fill' }).catch(() => undefined);
  });

  browser.runtime.onMessage.addListener((raw: unknown, sender) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return undefined;
    const msg = raw as BackgroundMessage;
    if (msg.type === 'open-dashboard') void openDashboard(msg.tab);
    if (msg.type === 'edit-application') return editLocalApplication(msg.edit);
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
