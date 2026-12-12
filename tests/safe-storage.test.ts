import { afterEach, expect, test, vi } from 'vitest';
import { readStorage, writeStorage } from '../src/lib/safe-storage';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

test('reads and writes through the browser storage', () => {
  expect(readStorage('local', 'k')).toBeNull();
  expect(writeStorage('local', 'k', 'v')).toBe(true);
  expect(readStorage('local', 'k')).toBe('v');
  expect(readStorage('session', 'k')).toBeNull();
});

test('blocked storage reads as empty and refuses writes instead of throwing', () => {
  vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });
  expect(readStorage('local', 'k')).toBeNull();
  expect(writeStorage('local', 'k', 'v')).toBe(false);
  vi.restoreAllMocks();
});

test('a full storage refuses the write', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  expect(writeStorage('local', 'k', 'v')).toBe(false);
  vi.restoreAllMocks();
});
