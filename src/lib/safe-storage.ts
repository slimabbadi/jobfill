/**
 * The only module that touches `localStorage` and `sessionStorage` (eslint.config.mjs enforces it).
 * Merely reading the property throws in some privacy modes and sandboxed frames, and a write throws when the
 * quota is full, so every access lands here and fails closed: reads give null, writes give false.
 */
type Area = 'local' | 'session';

function area(kind: Area): Storage | null {
  try {
    return kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
  } catch {
    return null;
  }
}

/** The stored text, or null when nothing is stored or storage can't be used. */
export function readStorage(kind: Area, key: string): string | null {
  try {
    return area(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Stores text and says whether it stuck. */
export function writeStorage(kind: Area, key: string, value: string): boolean {
  try {
    const storage = area(kind);
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
