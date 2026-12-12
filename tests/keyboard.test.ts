import { describe, expect, it } from 'vitest';
import { sectionShortcutIndex } from '../src/lib/keyboard';

const key = (code: string, init: Partial<KeyboardEventInit> = {}) => ({
  code, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...init,
});

describe('dashboard section shortcuts', () => {
  it('maps Alt+Shift+Digit1…5 by code, even where Option or Alt types a symbol', () => {
    expect(sectionShortcutIndex(key('Digit1', { altKey: true, shiftKey: true }))).toBe(0);
    expect(sectionShortcutIndex(key('Digit5', { altKey: true, shiftKey: true }))).toBe(4);
    // Firefox and Chromium reserve plain Alt+digit for tab switching, so it must not match.
    expect(sectionShortcutIndex(key('Digit2', { altKey: true }))).toBeNull();
    expect(sectionShortcutIndex(key('Digit2', { shiftKey: true }))).toBeNull();
    expect(sectionShortcutIndex(key('Digit2', { altKey: true, shiftKey: true, ctrlKey: true }))).toBeNull();
    expect(sectionShortcutIndex(key('Digit2', { altKey: true, shiftKey: true, metaKey: true }))).toBeNull();
  });

  it('ignores other digits and keys', () => {
    expect(sectionShortcutIndex(key('Digit6', { altKey: true, shiftKey: true }))).toBeNull();
    expect(sectionShortcutIndex(key('Digit0', { altKey: true, shiftKey: true }))).toBeNull();
    expect(sectionShortcutIndex(key('KeyA', { altKey: true, shiftKey: true }))).toBeNull();
  });
});
