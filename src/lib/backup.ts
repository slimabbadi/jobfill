import { getAll, getVariantFile, replaceAll, updateSettings } from './store';
import type { RestoreCounts } from './store';
import type { Profile, Resume, ResumeVariant } from './types';

export { applicationsCsv } from './csv';

const FORMAT = 'jobfill-backup';
/** 2 adds the résumé variants and their per-application links. */
const VERSION = 2;

/**
 * A variant's bytes live under their own key, so the file is resolved here and nested in the backup.
 * A tombstone's bytes are already gone: its name travels, the file does not. A live variant whose bytes
 * are missing travels as a tombstone too, because a backup this reader would refuse is worse than a record
 * that says plainly the file is gone.
 */
async function exportedVariants(variants: ResumeVariant[], at: number) {
  return Promise.all(variants.map(async (variant) => {
    const file = variant.deletedAt ? null : await getVariantFile(variant.id);
    if (!variant.deletedAt && !file) return { ...variant, deletedAt: at };
    return { ...variant, deletedAt: variant.deletedAt ?? null, ...(file ? { file } : {}) };
  }));
}

export async function backupJson(): Promise<string> {
  const data = await getAll();
  const exportedAt = new Date();
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    exportedAt: exportedAt.toISOString(),
    ...data,
    variants: await exportedVariants(data.variants, exportedAt.getTime()),
  }, null, 2);
}

/** From a page. The background records its own weekly backups with `updateLocalSettings`. */
export const markBackedUp = () => updateSettings({ lastBackupAt: Date.now() });

export function backupFileName(date = new Date()): string {
  return `jobfill-backup-${date.toISOString().slice(0, 10)}.json`;
}

/**
 * Replace everything with a backup's contents. Throws with a readable message on bad input.
 * A version of 1, or no version at all, restores what the file holds and invents no variant; a file from a
 * newer Jobfill is refused, because this reader would silently drop what it doesn't know.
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
  if (typeof version === 'number' && version > VERSION) {
    throw new Error('This backup was made by a newer Jobfill. Update the extension to restore it.');
  }
  const v2 = version === 2;
  const applications = parsed.applications ?? [];
  const answers = Array.isArray(parsed.answers) ? parsed.answers : [];
  return replaceAll({
    profile: (parsed.profile as Profile) ?? {},
    resume: (parsed.resume as Resume | null) ?? null,
    coverLetter: (parsed.coverLetter as Resume | null) ?? null,
    answers,
    applications,
    settings: parsed.settings,
    variants: v2 ? parsed.variants ?? [] : [],
    variantLinks: v2 ? parsed.variantLinks ?? {} : {},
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
