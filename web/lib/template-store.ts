import type { Db } from './db';
import { appSettings } from './db/schema';
import { parseFollowUpTemplates, templatesOrDefaults } from './templates';
import type { FollowUpTemplates, TemplatesSaveResult } from './templates';

/** One row read; these belong to the install, not to a job. */
export async function readFollowUpTemplates(db: Db): Promise<FollowUpTemplates> {
  const [row] = await db.select({ templates: appSettings.followUpTemplates }).from(appSettings).limit(1);
  return templatesOrDefaults(row?.templates);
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
