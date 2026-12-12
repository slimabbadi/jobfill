/**
 * Control characters a form cannot show: C0 except tab and line breaks, plus DEL. Postgres refuses
 * NUL outright and the rest would render as nothing or hide text. One home for the pattern, so a
 * form, the sync push and the import cannot disagree about what is printable.
 */
const RUN = '\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F';

/** Matches one unprintable character. Not global, so it is safe to reuse with `.test`. */
export const UNPRINTABLE = new RegExp(`[${RUN}]`);

/** Removes every unprintable character; tabs and line breaks stay. */
export function stripUnprintable(text: string): string {
  return text.replace(new RegExp(`[${RUN}]`, 'g'), '');
}
