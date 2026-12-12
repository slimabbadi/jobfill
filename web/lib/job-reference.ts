import { z } from 'zod';

/**
 * Saved posting text and recruiter contacts for one job. This module is pure: the panel, focused
 * tests and the server action that persists the value all read the same schema, so what the form
 * accepts is exactly what the server stores.
 */
export const JOB_REFERENCE_LIMITS = {
  description: 20_000,
  contacts: 20,
  name: 120,
  role: 120,
  email: 254,
} as const;

/**
 * Blank rows are dropped after validation (a contact half-typed then abandoned is not an error),
 * but the raw list is still bounded so a request can't make the server validate thousands of rows.
 */
export const MAX_SUBMITTED_CONTACTS = 200;

/**
 * The waitlist's pattern: umlauts are valid for German recruiters, control and invisible characters
 * are refused, and the domain needs a dot. Anchored, so an address can't smuggle a second one in.
 */
const EMAIL_PATTERN = /^[^\s@"\p{C}]{1,64}@(?=[^@]{1,255}$)[^\s@\p{C}]+\.[^\s@\p{C}]*[^\s@\p{C}.]$/u;

/** Postgres text cannot hold NUL; other C0 controls would render as nothing and hide text. */
export const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const INVISIBLE_EVERYWHERE = new RegExp(INVISIBLE.source, 'g');

/** Free text keeps its tab, line break and carriage return; every other C0 control and DEL goes. */
export const stripInvisible = (text: string): string => text.replace(INVISIBLE_EVERYWHERE, '');

const descriptionSchema = z
  .string({ error: 'The description must be text.' })
  .transform((text) => text.replace(/\r\n?/g, '\n'))
  .pipe(
    z.string().superRefine((text, ctx) => {
      if (INVISIBLE.test(text)) {
        ctx.addIssue({ code: 'custom', message: 'Remove the invisible characters from the description.' });
      } else if (text.length > JOB_REFERENCE_LIMITS.description) {
        ctx.addIssue({
          code: 'custom',
          // The length is named instead of cutting the text: nothing is ever shortened behind the owner's back.
          message: `That description is ${text.length.toLocaleString('en-US')} characters. Keep it to ${JOB_REFERENCE_LIMITS.description.toLocaleString('en-US')} or fewer.`,
        });
      }
    }),
  )
  // A description of only spaces reads as empty, so clearing it saves an empty description rather than litter.
  .transform((text) => (text.trim() ? text : ''));

const contactSchema = z
  .object({
    name: z.string({ error: 'The contact name must be text.' }).trim()
      .max(JOB_REFERENCE_LIMITS.name, { error: `Contact names can be up to ${JOB_REFERENCE_LIMITS.name} characters.` }),
    role: z.string({ error: 'The contact role must be text.' }).trim()
      .max(JOB_REFERENCE_LIMITS.role, { error: `Contact roles can be up to ${JOB_REFERENCE_LIMITS.role} characters.` }),
    email: z.string({ error: 'The contact email must be text.' }).trim()
      .max(JOB_REFERENCE_LIMITS.email, { error: `Email addresses can be up to ${JOB_REFERENCE_LIMITS.email} characters.` })
      // Empty is allowed: a name and role are still worth keeping.
      .refine((email) => !email || EMAIL_PATTERN.test(email.normalize('NFC')), { error: 'Check the email address.' }),
  })
  .superRefine((contact, ctx) => {
    // A row with only a role can't be identified or contacted, so it is an error rather than a silent drop.
    if (!contact.name && !contact.email && contact.role) {
      ctx.addIssue({ code: 'custom', message: 'Add a name or an email for this contact.' });
    }
  });

const contactsSchema = z
  .array(contactSchema, { error: 'Contacts must be a list.' })
  .max(MAX_SUBMITTED_CONTACTS, { error: 'That is too many contacts to save.' })
  // Untouched rows disappear; nothing typed is discarded.
  .transform((contacts) => contacts.filter((contact) => contact.name || contact.role || contact.email))
  .refine((contacts) => contacts.length <= JOB_REFERENCE_LIMITS.contacts, {
    error: `Add up to ${JOB_REFERENCE_LIMITS.contacts} contacts.`,
  });

/**
 * The typed value the panel sends and the action stores. Description and contacts are independent:
 * either may be empty, and saving one never requires the other.
 */
export const jobReferenceSchema = z
  .object({ description: descriptionSchema, contacts: contactsSchema }, {
    error: 'These details did not arrive in a form Jobfill can read.',
  })
  .transform((value) => ({ description: value.description, contacts: value.contacts }));

export type JobReference = z.infer<typeof jobReferenceSchema>;
export type JobContact = JobReference['contacts'][number];

/** A fresh value for a job with nothing saved yet. Copy it before changing anything. */
export const EMPTY_JOB_REFERENCE: JobReference = { description: '', contacts: [] };

/** Messages keyed by schema path: "description", "contacts", "contacts.0", "contacts.0.email". */
export type JobReferenceIssues = Record<string, string>;

export type JobReferenceParseResult =
  | { ok: true; value: JobReference }
  | { ok: false; message: string; issues: JobReferenceIssues };

/**
 * Validates and normalizes an untrusted value without throwing. The server action must call this
 * (or `jobReferenceSchema.safeParse`) before writing, after it has checked the caller is the owner.
 */
export function parseJobReference(input: unknown): JobReferenceParseResult {
  const result = jobReferenceSchema.safeParse(input);
  if (result.success) return { ok: true, value: result.data };

  const issues: JobReferenceIssues = {};
  for (const issue of result.error.issues) {
    const key = issue.path.length ? issue.path.join('.') : 'form';
    issues[key] ??= issue.message;
  }
  const messages = [...new Set(result.error.issues.map((issue) => issue.message))];
  return { ok: false, message: messages.length === 1 ? messages[0] : 'Check the highlighted details.', issues };
}

/** True when there is something worth showing, as opposed to two empty states. */
export function hasJobReference(value: JobReference | null | undefined): value is JobReference {
  return !!value && (value.description.trim() !== '' || value.contacts.length > 0);
}

/**
 * The only link a contact produces. The address is validated here and encoded, so a click opens a
 * mail draft and nothing else; the panel never scrapes, sends or prefetches anything.
 */
export function mailtoHref(email: string): string | null {
  const address = email.trim().normalize('NFC');
  if (!address || address.length > JOB_REFERENCE_LIMITS.email || !EMAIL_PATTERN.test(address)) return null;
  return `mailto:${encodeURIComponent(address)}`;
}

export interface JobReferenceSaved {
  ok: true;
  /** The value as stored, after trimming and dropping blank rows. The panel shows this next. */
  value: JobReference;
}

export interface JobReferenceRejected {
  ok: false;
  /** A sentence for the top of the form, e.g. "Check the highlighted details." */
  message: string;
  /** Optional field messages, keyed like `JobReferenceIssues`. */
  issues?: JobReferenceIssues;
}

export type JobReferenceSaveResult = JobReferenceSaved | JobReferenceRejected;

/**
 * The async server action the panel calls. It receives the job id and the whole typed value, so a
 * description can be saved without contacts, contacts without a description, and either cleared.
 * It must authenticate the owner and validate through `jobReferenceSchema` before writing.
 */
export type SaveJobReference = (jobId: string, value: JobReference) => Promise<JobReferenceSaveResult>;
