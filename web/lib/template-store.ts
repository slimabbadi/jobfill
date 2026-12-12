import { eq } from 'drizzle-orm';
import type { Db } from './db';
import { appSettings } from './db/schema';
import { parseFollowUpTemplates, templatesOrDefaults } from './templates';
import type { FollowUpTemplates, TemplatesSaveResult } from './templates';

/** One row read; these belong to the install, not to a job. */
export async function readFollowUpTemplates(db: Db): Promise<FollowUpTemplates> {
  const [row] = await db.select({ templates: appSettings.followUpTemplates }).from(appSettings).limit(1);
  return templatesOrDefaults(row?.templates);
}

/**
 * Only what the owner actually saved, for exports: a file must not present the starter texts as
 * something the owner wrote. Null when nothing is stored or the stored value is damaged.
 */
export async function storedFollowUpTemplates(db: Db): Promise<FollowUpTemplates | null> {
  const [row] = await db.select({ templates: appSettings.followUpTemplates }).from(appSettings).limit(1);
  if (!row?.templates) return null;
  const parsed = parseFollowUpTemplates(row.templates);
  return parsed.ok ? parsed.value : null;
}

export async function saveFollowUpTemplates(db: Db, value: FollowUpTemplates): Promise<void> {
  await db.insert(appSettings)
    .values({ id: 'app', followUpTemplates: value })
    .onConflictDoUpdate({ target: appSettings.id, set: { followUpTemplates: value } });
}

/** Validates both language variants before writing either, so one bad field changes nothing. */
export async function storeFollowUpTemplates(db: Db, input: unknown): Promise<TemplatesSaveResult> {
  const parsed = parseFollowUpTemplates(input);
  if (!parsed.ok) return parsed;
  await saveFollowUpTemplates(db, parsed.value);
  return { ok: true, value: parsed.value };
}

/**
 * An export carries the templates so another server reads the same words. They fill in only when
 * this install has none, like a job's saved details, and a damaged block is reported instead of
 * replacing working templates.
 */
export async function importFollowUpTemplates(db: Db, input: unknown): Promise<'imported' | 'kept' | 'invalid'> {
  const parsed = parseFollowUpTemplates(input);
  if (!parsed.ok) return 'invalid';
  const [row] = await db.select({ templates: appSettings.followUpTemplates }).from(appSettings).limit(1);
  if (row?.templates) return 'kept';
  if (row) await db.update(appSettings).set({ followUpTemplates: parsed.value }).where(eq(appSettings.id, 'app'));
  else await db.insert(appSettings).values({ id: 'app', followUpTemplates: parsed.value });
  return 'imported';
}
