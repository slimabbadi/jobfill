import { expect, it } from 'vitest';
import { ago, agoInline } from '@/lib/dates';

const now = new Date('2026-12-11T10:00:00Z');
const daysBefore = (n: number) => new Date(now.getTime() - n * 86_400_000);

it('says how long ago, then gives a date', () => {
  expect(ago(now, now)).toBe('Today');
  expect(ago(daysBefore(1), now)).toBe('Yesterday');
  expect(ago(daysBefore(9), now)).toBe('9 days ago');
  expect(ago(daysBefore(20), now)).toBe('21 Nov');
});

it('keeps the year for dates before this year', () => {
  expect(ago(new Date('2025-11-24T12:00:00Z'), now)).toBe('24 Nov 2025');
});

it('lowercases only the relative words in the middle of a sentence', () => {
  expect(agoInline(daysBefore(1), now)).toBe('yesterday');
  expect(agoInline(daysBefore(9), now)).toBe('9 days ago');
  expect(agoInline(daysBefore(20), now)).toBe('21 Nov');
});
