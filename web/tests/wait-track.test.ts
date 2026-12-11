import { expect, it } from 'vitest';
import { waitScale } from '@/lib/wait-track';

const QUIET = 14;

it('fills the track with the longest wait, with no 28-day minimum', () => {
  const scale = waitScale([2, 3, 1], QUIET);
  expect(scale.longest).toBe(3);
  expect(scale.fill(3)).toBe(100);
  expect(scale.fill(1)).toBeCloseTo(33.33, 1);
});

it('scales to a wait longer than the threshold and puts the tick where the threshold falls', () => {
  const scale = waitScale([56, 28, 7], QUIET);
  expect(scale.fill(56)).toBe(100);
  expect(scale.fill(28)).toBe(50);
  expect(scale.tick).toBe(25);
});

it('shows no tick when the longest wait has not passed the threshold', () => {
  expect(waitScale([3, 10], QUIET).tick).toBeNull();
  expect(waitScale([QUIET], QUIET).tick).toBeNull();
  expect(waitScale([QUIET + 1], QUIET).tick).toBeCloseTo(93.3, 1);
});

it('draws nothing, and does not divide by zero, when everyone applied today', () => {
  const scale = waitScale([0, 0], QUIET);
  expect(scale.longest).toBe(0);
  expect(scale.fill(0)).toBe(0);
  expect(scale.tick).toBeNull();
  expect(waitScale([], QUIET).fill(0)).toBe(0);
});

it('leaves a zero-day wait empty next to longer ones', () => {
  const scale = waitScale([0, 5], QUIET);
  expect(scale.fill(0)).toBe(0);
  expect(scale.fill(5)).toBe(100);
});
