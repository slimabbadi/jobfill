import { z } from 'zod';
import { UNPRINTABLE } from './unprintable';

/**
 * Follow-up messages the owner keeps in German and English. They are copied into an editable field
 * on a job and never sent: Jobfill has no mail client and no send action here. This module is pure,
 * so the client, the tests and the Settings form read the same rules.
 */
export const TEMPLATE_LANGUAGES = ['de', 'en'] as const;
export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number];

export const TEMPLATE_LABEL: Record<TemplateLanguage, string> = { de: 'Deutsch', en: 'English' };

export interface FollowUpTemplate {
  subject: string;
  body: string;
}

export type FollowUpTemplates = Record<TemplateLanguage, FollowUpTemplate>;

export const TEMPLATE_LIMITS = { subject: 200, body: 5_000 } as const;

/** The values a template can name. The owner writes them as {company}, {role} and {link}. */
export const TEMPLATE_PLACEHOLDERS = ['company', 'role', 'link'] as const;
export type TemplateValues = Record<(typeof TEMPLATE_PLACEHOLDERS)[number], string>;

/**
 * Starting points, German and English. They are only what an empty Settings field shows: saving a
 * template replaces it, and clearing a field brings this text back.
 */
export const DEFAULT_FOLLOW_UP_TEMPLATES: FollowUpTemplates = {
  de: {
    subject: 'Rückfrage zu meiner Bewerbung als {role} bei {company}',
    body: [
      'Sehr geehrte Damen und Herren,',
      '',
      'vielen Dank für das Gespräch.',
      '',
      'Ich melde mich mit einer kurzen Frage zu meiner Bewerbung als {role} bei {company}.',
      '',
      'Die Stellenausschreibung finden Sie hier: {link}',
      '',
      'Über eine kurze Rückmeldung freue ich mich.',
      '',
      'Mit freundlichen Grüßen',
    ].join('\n'),
  },
  en: {
    subject: 'Following up on my application for {role} at {company}',
    body: [
      'Hello,',
      '',
      'Thank you for the conversation.',
      '',
      'I am following up on my application for {role} at {company}.',
      '',
      'The posting is here: {link}',
      '',
      'I would be glad to hear back.',
      '',
      'Best regards',
    ].join('\n'),
  },
};

const PLACEHOLDER = /\{(company|role|link)\}/g;

/** Words that introduce a placeholder in the shipped templates, in both languages. */
const PREPOSITIONS = 'als|bei|für|von|zu|at|for|of|to';

/**
 * The subject is one line, so the body's line-dropping rule cannot apply. A missing value instead
 * takes the word that introduces it, so "… als {role} bei {company}" with no company reads
 * "… als Senior Engineer" and never "… als Senior Engineer bei ".
 */
function fillSubject(subject: string, lookup: (name: string) => string): string {
  let text = subject.replace(/\r\n?/g, ' ');
  for (const name of TEMPLATE_PLACEHOLDERS) {
    if (lookup(name)) continue;
    text = text.replace(new RegExp(`\\s+(?:${PREPOSITIONS})\\s*\\{${name}\\}`, 'gi'), '');
    text = text.replace(`{${name}}`, '');
  }
  return text
    .replace(PLACEHOLDER, (_, name: string) => lookup(name))
    .replace(new RegExp(`\\s+(?:${PREPOSITIONS})\\s*$`, 'i'), '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fills a template with the job's own words. A body line that names something this job doesn't have
 * — usually the posting link — is left out instead of leaving a dangling "here:" behind. Unknown
 * braces are the owner's text and stay as they are.
 */
export function fillTemplate(template: FollowUpTemplate, values: Partial<TemplateValues>): FollowUpTemplate {
  const lookup = (name: string) => values[name as keyof TemplateValues]?.trim() ?? '';
  const fill = (text: string) => text.replace(PLACEHOLDER, (_, name: string) => lookup(name));
  const missing = (line: string) => [...line.matchAll(PLACEHOLDER)].some((match) => !lookup(match[1]));
  const body = template.body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !missing(line))
    .map(fill)
    .join('\n')
    .trim();
  return { subject: fillSubject(template.subject, lookup), body };
}

/** What Copy puts on the clipboard: the subject, then the body. */
export function templateText(template: FollowUpTemplate): string {
  return [template.subject.trim(), template.body.trim()].filter(Boolean).join('\n\n');
}

const line = (limit: number) =>
  z.string({ error: 'This template must be text.' })
    .transform((text) => text.replace(/\r\n?/g, '\n'))
    .refine((text) => !UNPRINTABLE.test(text), { error: 'Remove the invisible characters.' })
    .refine((text) => text.length <= limit, { error: `Keep this line to ${limit.toLocaleString('en-US')} characters or fewer.` });

const language = z.object({
  subject: line(TEMPLATE_LIMITS.subject).transform((text) => text.trim()),
  body: line(TEMPLATE_LIMITS.body).transform((text) => (text.trim() ? text.trim() : '')),
});

/** The complete pair Settings sends and the server stores. Both languages are saved together. */
export const followUpTemplatesSchema = z.object({ de: language, en: language });

export type TemplatesParseResult =
  | { ok: true; value: FollowUpTemplates }
  | { ok: false; message: string; issues: Record<string, string> };

export function parseFollowUpTemplates(input: unknown): TemplatesParseResult {
  const result = followUpTemplatesSchema.safeParse(input);
  if (result.success) return { ok: true, value: result.data };
  const issues: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.');
    issues[key] ??= issue.message;
  }
  return { ok: false, message: 'Check the highlighted template fields.', issues };
}

/** The saved templates, each falling back to its starter text when it was never saved or cleared. */
export function templatesOrDefaults(value: unknown): FollowUpTemplates {
  const parsed = followUpTemplatesSchema.partial({ de: true, en: true }).safeParse(value);
  if (!parsed.success) return DEFAULT_FOLLOW_UP_TEMPLATES;
  return {
    de: {
      subject: parsed.data.de?.subject || DEFAULT_FOLLOW_UP_TEMPLATES.de.subject,
      body: parsed.data.de?.body || DEFAULT_FOLLOW_UP_TEMPLATES.de.body,
    },
    en: {
      subject: parsed.data.en?.subject || DEFAULT_FOLLOW_UP_TEMPLATES.en.subject,
      body: parsed.data.en?.body || DEFAULT_FOLLOW_UP_TEMPLATES.en.body,
    },
  };
}

/** The Settings action's answer: the stored value, or what to fix. */
export type TemplatesSaveResult =
  | { ok: true; value: FollowUpTemplates }
  | { ok: false; message: string; issues: Record<string, string> };

