import { stripUnprintable } from './unprintable';

/** Posting text is pasted by the owner in one place and then travels: keep the cleaning in one. */
export const POSTING_TEXT_LIMIT = 20_000;

/**
 * The posting text as it can be stored: Windows line endings become plain ones, and control
 * characters are dropped through the shared unprintable rule. Tabs and line breaks are kept, since
 * a posting uses them.
 */
export function sanitizePostingText(text: string): string {
  return stripUnprintable(text.replace(/\r\n?/g, '\n'));
}
