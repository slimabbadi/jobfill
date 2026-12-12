/**
 * Dashboard section shortcuts. Alt+Shift is deliberate: plain Alt+1…9 switches tabs on Linux and
 * Windows, and macOS Option+digit types a symbol, but `event.code` stays Digit1…Digit5.
 */
export const SECTION_SHORTCUT_COUNT = 5;

export function sectionShortcutIndex(
  event: Pick<KeyboardEvent, 'code' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>,
): number | null {
  if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return null;
  const match = /^Digit([1-9])$/.exec(event.code);
  if (!match) return null;
  const index = Number(match[1]) - 1;
  return index < SECTION_SHORTCUT_COUNT ? index : null;
}
