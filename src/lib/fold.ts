const FOLD_KEY = 'jobfill:withdrawn-folded';

/** Whether the Withdrawn fold was left open. Storage can be unavailable (private mode, quota), so only then fall back closed. */
export function readWithdrawnOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(FOLD_KEY) === 'open';
  } catch {
    return false;
  }
}

export function writeWithdrawnOpen(open: boolean): void {
  try {
    globalThis.localStorage?.setItem(FOLD_KEY, open ? 'open' : 'folded');
  } catch {
    // The fold still works for this view; not remembering it is the only loss.
  }
}
