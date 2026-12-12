import { getAll, getVariantFile, replaceAll, updateSettings } from './store';
import type { RestoreCounts } from './store';
import type { Profile, Resume, ResumeVariant } from './types';

export { applicationsCsv } from './csv';

const FORMAT = 'jobfill-backup';
/** 2 adds the résumé variants and their per-application links. */
const VERSION = 2;

/**
 * A variant's bytes live under their own key, so the file is resolved here and nested in the backup.
 * A tombstone's bytes are already gone: its name travels, the file does not.
 */
async function exportedVariants(variants: ResumeVariant[]) {
  return Promise.all(variants.map(async (variant) => {
    const file = variant.deletedAt ? null : await getVariantFile(variant.id);
    return { ...variant, deletedAt: variant.deletedAt ?? null, ...(file ? { file } : {}) };
  }));
}

export async function backupJson(): Promise<string> {
  const data = await getAll();
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    ...data,
    variants: await exportedVariants(data.variants),
  }, null, 2);
}

/** From a page. The background records its own weekly backups with `updateLocalSettings`. */
export const markBackedUp = () => updateSettings({ lastBackupAt: Date.now() });

export function backupFileName(date = new Date()): string {
  return `jobfill-backup-${date.toISOString().slice(0, 10)}.json`;
}

/**
 * Replace everything with a backup's contents. Throws with a readable message on bad input.
 * Version 1 (or a file from before versions) restores what it holds and invents no variant.
 */
export async function restoreJson(text: string): Promise<RestoreCounts> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file isn’t valid JSON. Choose a file exported from Jobfill.');
  }
  if (parsed.format !== FORMAT) throw new Error('This file isn’t a Jobfill backup.');
  const { version } = parsed;
  if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version) || version < 1)) {
    throw new Error('This file doesn’t say which Jobfill version made it. Choose a file exported from Jobfill.');
  }
  // Reading the version is what stops an older extension from quietly dropping what it doesn't know.
  if (typeof version === 'number' && version > VERSION) {
    throw new Error('This backup was made by a newer Jobfill. Update the extension to restore it.');
  }
  const applications = parsed.applications ?? [];
  const answers = Array.isArray(parsed.answers) ? parsed.answers : [];
  return replaceAll({
    profile: (parsed.profile as Profile) ?? {},
    resume: (parsed.resume as Resume | null) ?? null,
    coverLetter: (parsed.coverLetter as Resume | null) ?? null,
    answers,
    applications,
    settings: parsed.settings,
    variants: version === 2 ? parsed.variants ?? [] : [],
    variantLinks: version === 2 ? parsed.variantLinks ?? {} : {},
  });
}

export function downloadText(text: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
