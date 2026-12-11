import { expect, it } from 'vitest';
import { SEEN_KEY, eventKey, readKeys, remember, step, summary, writeKeys } from '@/lib/whats-new';

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

it('keys an email by a stable hash that does not contain its id', () => {
  const key = eventKey('18c2f0a9b7d3e411');
  expect(key).toBe(eventKey('18c2f0a9b7d3e411'));
  expect(key).not.toContain('18c2f0a9b7d3e411');
  expect(key).toMatch(/^[0-9a-z]+$/);
  expect(new Set(Array.from({ length: 2000 }, (_, i) => eventKey(`msg-${i}`))).size).toBe(2000);
});

it('marks an existing backlog seen on the first visit, without showing it', () => {
  expect(step(['a', 'b'], null, [], true)).toEqual({ seen: ['a', 'b'], shown: [], revealed: [] });
  // A hidden tab does not establish a baseline until the owner can see it.
  expect(step(['a', 'b'], null, [], false)).toEqual({ seen: null, shown: [], revealed: [] });
});

it('retains the whole current queue when it exceeds the history limit', () => {
  const queue = Array.from({ length: 501 }, (_, i) => `event-${i}`);
  const baseline = step(queue, null, [], true);
  const arrival = step([...queue, 'new'], baseline.seen, [], true);
  expect(arrival.revealed).toEqual(['new']);
  expect(step([...queue, 'new'], arrival.seen, [], true).revealed).toEqual([]);
});

it('reveals unseen events once, and keeps them on screen without replaying on a reload', () => {
  const first = step(['a', 'b', 'c'], ['a'], [], true);
  expect(first).toEqual({ seen: ['a', 'b', 'c'], shown: ['b', 'c'], revealed: ['b', 'c'] });
  const reload = step(['a', 'b', 'c'], first.seen, first.shown, true);
  expect(reload).toEqual({ seen: null, shown: ['b', 'c'], revealed: [] });
  // A new tab has nothing shown in it yet, and everything is seen.
  expect(step(['a', 'b', 'c'], first.seen, [], true)).toEqual({ seen: null, shown: [], revealed: [] });
});

it('reveals only the new arrival when more mail comes in while the panel is open', () => {
  expect(step(['a', 'b', 'd'], ['a', 'b'], ['b'], true)).toEqual({ seen: ['a', 'b', 'd'], shown: ['b', 'd'], revealed: ['d'] });
});

it('leaves unseen events unseen while the owner cannot see them, then reveals them', () => {
  expect(step(['a', 'b'], ['a'], [], false)).toEqual({ seen: null, shown: [], revealed: [] });
  expect(step(['a', 'b'], ['a'], [], true).revealed).toEqual(['b']);
});

it('drops an event from the panel once it no longer waits, such as an accepted reply', () => {
  expect(step(['c'], ['a', 'b', 'c'], ['b', 'c'], true)).toEqual({ seen: null, shown: ['c'], revealed: [] });
});

it('keeps a reply seen across accepting and undoing it', () => {
  const seen = ['a', 'b'];
  // Accepted: it leaves the list, but stays in the seen list.
  expect(step(['a'], seen, ['b'], true).seen).toBeNull();
  // Undone: back as pending, and not news again.
  expect(step(['a', 'b'], seen, [], true)).toEqual({ seen: null, shown: [], revealed: [] });
});

it('remembers the newest keys up to the limit, without duplicates', () => {
  expect(remember(['a', 'b', 'c'], ['b', 'd'], 3)).toEqual(['c', 'b', 'd']);
  expect(remember([], ['x', 'x'])).toEqual(['x']);
});

it('reads nothing stored as a first visit, damaged storage as a fresh start, and blocked storage as unusable', () => {
  const storage = memory();
  expect(readKeys(() => storage, SEEN_KEY)).toBeNull();
  expect(writeKeys(() => storage, SEEN_KEY, ['a'])).toBe(true);
  expect(readKeys(() => storage, SEEN_KEY)).toEqual(['a']);
  storage.setItem(SEEN_KEY, '{not json');
  expect(readKeys(() => storage, SEEN_KEY)).toBeNull();
  const blocked = () => { throw new DOMException('denied', 'SecurityError'); };
  expect(readKeys(blocked, SEEN_KEY)).toBeUndefined();
  expect(writeKeys(blocked, SEEN_KEY, ['a'])).toBe(false);
});

it('sums up what arrived in one plain sentence', () => {
  expect(summary(1, 0)).toBe('1 reply to check.');
  expect(summary(2, 1)).toBe('2 replies to check and 1 application found in your email.');
  expect(summary(0, 3)).toBe('3 applications found in your email.');
});
