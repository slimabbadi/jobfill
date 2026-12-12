import { getAll, replaceAll, updateSettings } from './store';
import type { Backup } from './store';

export { applicationsCsv } from './csv';

const FORMAT = 'jobfill-backup';

export async function backupJson(): Promise<string> {
  const data = await getAll();
  return JSON.stringify({ format: FORMAT, version: 1, exportedAt: new Date().toISOString(), ...data }, null, 2);
}

/** From a page. The background records its own weekly backups with `updateLocalSettings`. */
export const markBackedUp = () => updateSettings({ lastBackupAt: Date.now() });

export type ExportOutcome = { downloaded: false } | { downloaded: true; reminderSaved: boolean };

interface ExportSteps {
  build: () => Promise<string>;
  download: (text: string, filename: string, type: string) => void;
  remember: () => Promise<unknown>;
}

/**
 * Starts the backup download, then records the date for the reminder. They are separate outcomes: once the
 * file has started downloading, a failed reminder write must not read as a failed export, or a retry would
 * download a second copy.
 */
export async function exportBackupFile(
  steps: ExportSteps = { build: backupJson, download: downloadText, remember: markBackedUp },
): Promise<ExportOutcome> {
  try {
    steps.download(await steps.build(), backupFileName(), 'application/json');
  } catch (error) {
    console.error('Jobfill: could not export the backup:', error);
    return { downloaded: false };
  }
  try {
    await steps.remember();
    return { downloaded: true, reminderSaved: true };
  } catch (error) {
    console.error('Jobfill: could not record the backup date:', error);
    return { downloaded: true, reminderSaved: false };
  }
}

/** What to tell the owner after an export; empty when nothing needs saying. */
export function exportMessage(outcome: ExportOutcome): string {
  if (!outcome.downloaded) return 'Couldn’t export the backup. Try again.';
  if (!outcome.reminderSaved) return 'Backup downloaded. Jobfill couldn’t record the date, so the backup reminder may stay. Don’t export again.';
  return '';
}

export function backupFileName(date = new Date()): string {
  return `jobfill-backup-${date.toISOString().slice(0, 10)}.json`;
}

/** Replace everything with a backup's contents. Throws with a readable message on bad input. */
export async function restoreJson(text: string): Promise<{ applications: number; answers: number }> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file isn’t valid JSON. Choose a file exported from Jobfill.');
  }
  if (parsed.format !== FORMAT) throw new Error('This file isn’t a Jobfill backup.');
  const applications = parsed.applications ?? [];
  const answers = Array.isArray(parsed.answers) ? parsed.answers : [];
  await replaceAll({
    profile: (parsed.profile as Backup['profile']) ?? {},
    resume: (parsed.resume as Backup['resume']) ?? null,
    coverLetter: (parsed.coverLetter as Backup['coverLetter']) ?? null,
    answers,
    applications,
    settings: parsed.settings,
  });
  return { applications: Array.isArray(applications) ? applications.length : 0, answers: answers.length };
}

export function downloadText(text: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
