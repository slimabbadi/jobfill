/** Posting text is pasted by the owner in one place and then travels: keep the cleaning in one. */
export const POSTING_TEXT_LIMIT = 20_000;

/**
 * The posting text as it can be stored: Windows line endings become plain ones, and control
 * characters are dropped because Postgres cannot store NUL and the rest would hide text. Tabs and
 * line breaks are kept, since a posting uses them.
 */
export function sanitizePostingText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}
