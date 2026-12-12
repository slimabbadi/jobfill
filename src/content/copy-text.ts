/**
 * Copy plain text to the clipboard from the side panel. `navigator.clipboard` needs a secure,
 * focused document, so a missing or rejected write falls back to the old selection route inside
 * the panel's own shadow root. Never throws: the caller reports success or failure in the status
 * region. Nothing is stored, synced or logged.
 */
export async function copyText(text: string, root: ShadowRoot): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Insecure context, permission denied, or the document lost focus: try the selection route.
  }
  return copyBySelection(text, root);
}

function copyBySelection(text: string, root: ShadowRoot): boolean {
  if (typeof document.execCommand !== 'function') return false;
  // Leave focus where it was, so copying doesn't pull the reader out of the row.
  const previous = root.activeElement as HTMLElement | null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.style.cssText = 'position: fixed; top: 0; left: -9999px; height: 1px; width: 1px; opacity: 0;';
  root.append(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    previous?.focus({ preventScroll: true });
  }
}
