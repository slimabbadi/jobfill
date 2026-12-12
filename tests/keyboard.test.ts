import { describe, expect, it } from 'vitest';
import { sectionShortcutIndex } from '../src/lib/keyboard';
import { isTyping } from '../src/ui/useSelection';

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

describe('isTyping', () => {
  it('covers native fields, contenteditable variants and IME composition', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const rich = document.createElement('div');
    rich.setAttribute('contenteditable', '');
    const plain = document.createElement('div');
    plain.setAttribute('contenteditable', 'plaintext-only');
    const locked = document.createElement('div');
    locked.setAttribute('contenteditable', 'false');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';

    expect(isTyping(input)).toBe(true);
    expect(isTyping(textarea)).toBe(true);
    expect(isTyping(select)).toBe(true);
    expect(isTyping(rich)).toBe(true);
    expect(isTyping(plain)).toBe(true);
    expect(isTyping(locked)).toBe(false);
    expect(isTyping(checkbox)).toBe(false);
    // Composing means an IME owns the keystroke, whatever the target is.
    expect(isTyping(document.body, true)).toBe(true);
  });
});
