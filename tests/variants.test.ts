import { expect, it } from 'vitest';
import {
  applyLinkCorrection, dataUrlBytes, lastVariant, linkFor, liveVariants, MAX_CORRECTIONS, MAX_VARIANT_BYTES,
  MAX_VARIANT_DATA_URL, MAX_VARIANT_TOTAL_BYTES, MAX_VARIANTS, variantCapProblem, variantUsage,
} from '../src/lib/variants';
import type { ResumeVariant, VariantLink } from '../src/lib/types';

const variant = (over: Partial<ResumeVariant> = {}): ResumeVariant => ({
  id: crypto.randomUUID(),
  name: 'Backend, English',
  fileName: 'cv-en.pdf',
  type: 'application/pdf',
  size: 1000,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const link = (variantId: string, at: number, over: Partial<VariantLink> = {}): VariantLink => ({
  variantId, at, source: 'chosen', corrections: [], ...over,
});

it('keeps the caps the design chose', () => {
  expect([MAX_VARIANTS, MAX_VARIANT_BYTES, MAX_VARIANT_TOTAL_BYTES]).toEqual([6, 8 * 1024 * 1024, 30 * 1024 * 1024]);
});

it('bounds a file’s data URL by the bytes it may decode to, not by a round number', () => {
  // Base64 is 4 characters per 3 bytes: a full 8 MB file must still fit, and nothing larger may.
  expect(MAX_VARIANT_DATA_URL).toBe(Math.ceil(MAX_VARIANT_BYTES / 3) * 4 + 128);
  // 8 MB is not a multiple of 3, so its base64 ends with one '='.
  const fullFile = `${'A'.repeat(Math.ceil(MAX_VARIANT_BYTES / 3) * 4 - 1)}=`;
  expect(dataUrlBytes(`data:application/pdf;base64,${fullFile}`)).toBe(MAX_VARIANT_BYTES);
  expect(`data:application/pdf;base64,${fullFile}`.length).toBeLessThanOrEqual(MAX_VARIANT_DATA_URL);
});

it('measures a file from its base64 payload', () => {
  expect(dataUrlBytes('data:application/pdf;base64,AAAA')).toBe(3);
  expect(dataUrlBytes('data:application/pdf;base64,AAA=')).toBe(2);
  expect(dataUrlBytes('data:application/pdf;base64,AA==')).toBe(1);
  expect(dataUrlBytes('not a data url')).toBeUndefined();
});

it('defaults to the variant of the most recent link', () => {
  const older = variant({ name: 'Backend' });
  const newer = variant({ name: 'Frontend' });
  const variants = [older, newer];
  const links = { a: link(older.id, 100), b: link(newer.id, 200) };
  expect(lastVariant(variants, links)).toBe(newer);
});

it('falls back to the newest link whose variant still exists, then to the first live variant', () => {
  const live = variant({ name: 'Backend' });
  const deleted = variant({ name: 'Old', deletedAt: 5 });
  const links = { a: link(live.id, 100), b: link(deleted.id, 200) };
  expect(lastVariant([live, deleted], links)).toBe(live);
  expect(lastVariant([live, deleted], { b: link(deleted.id, 200) })).toBe(live);
  expect(lastVariant([live, deleted], {})).toBe(live);
});

it('has no default when nothing can be linked', () => {
  expect(lastVariant([], {})).toBeUndefined();
  const deleted = variant({ deletedAt: 5 });
  expect(lastVariant([deleted], { a: link(deleted.id, 100) })).toBeUndefined();
});

it('links the variant the owner picked, and marks an unpicked one as assumed', () => {
  const chosen = variant();
  const links = { a: link(chosen.id, 100) };
  expect(linkFor([chosen], links, 'app-1', chosen.id, 500)).toEqual({
    variantId: chosen.id, at: 500, source: 'chosen', corrections: [],
  });
  expect(linkFor([chosen], links, 'app-2', undefined, 600)).toEqual({
    variantId: chosen.id, at: 600, source: 'default', corrections: [],
  });
});

it('keeps a link the owner chose, so a later fill does not rewrite it', () => {
  const chosen = variant();
  const existing = link(chosen.id, 100);
  expect(linkFor([chosen], { 'app-1': existing }, 'app-1', undefined, 500)).toBe(existing);
});

it('keeps an assumed link when nothing new is picked', () => {
  const assumed = variant();
  const existing = link(assumed.id, 100, { source: 'default' });
  expect(linkFor([assumed], { 'app-1': existing }, 'app-1', undefined, 500)).toBe(existing);
});

it('replaces an assumed link with a later explicit choice', () => {
  const assumed = variant({ name: 'Backend' });
  const picked = variant({ name: 'Frontend' });
  const existing = link(assumed.id, 100, { source: 'default' });
  expect(linkFor([assumed, picked], { 'app-1': existing }, 'app-1', picked.id, 500)).toEqual({
    variantId: picked.id, at: 500, source: 'chosen', corrections: [],
  });
});

it('never links a variant nothing knows, but keeps the link the application has', () => {
  const assumed = variant();
  const existing = link(assumed.id, 100, { source: 'default' });
  expect(linkFor([assumed], { 'app-1': existing }, 'app-1', 'no-such-id', 500)).toBe(existing);
  expect(linkFor([assumed], { 'app-1': existing }, 'app-2', 'no-such-id', 500)).toBeUndefined();
});

it('never links a variant nothing knows, and keeps a deleted one linkable', () => {
  expect(linkFor([variant()], {}, 'app-1', 'no-such-id', 500)).toBeUndefined();
  const deleted = variant({ deletedAt: 5 });
  expect(linkFor([deleted], {}, 'app-1', deleted.id, 500)).toMatchObject({ variantId: deleted.id, source: 'chosen' });
});

it('moves the link on a correction and appends the trail, leaving when it was linked alone', () => {
  const before = link('a', 100, { source: 'default' });
  const corrected = applyLinkCorrection(before, 'b', 700);
  expect(corrected).toEqual({
    variantId: 'b', at: 100, source: 'chosen', corrections: [{ from: 'a', to: 'b', at: 700 }],
  });
  expect(applyLinkCorrection(corrected, 'c', 800).corrections).toEqual([
    { from: 'a', to: 'b', at: 700 },
    { from: 'b', to: 'c', at: 800 },
  ]);
});

it('corrects an application that had no link at all', () => {
  expect(applyLinkCorrection(undefined, 'a', 700)).toEqual({
    variantId: 'a', at: 700, source: 'chosen', corrections: [{ from: undefined, to: 'a', at: 700 }],
  });
});

it('keeps the newest corrections and drops the oldest', () => {
  let corrected: VariantLink | undefined;
  for (let i = 0; i <= MAX_CORRECTIONS; i++) corrected = applyLinkCorrection(corrected, `v${i}`, i);
  if (!corrected) throw new Error('Expected a corrected link');
  expect(corrected.corrections).toHaveLength(MAX_CORRECTIONS);
  expect(corrected.corrections.at(0)?.to).toBe('v1');
  expect(corrected.corrections.at(-1)?.to).toBe(`v${MAX_CORRECTIONS}`);
});

it('counts and weighs live variants only, because a tombstone holds no bytes', () => {
  const live = variant({ size: 1000 });
  const deleted = variant({ size: 2000, deletedAt: 5 });
  expect(liveVariants([live, deleted])).toEqual([live]);
  expect(variantUsage([live, deleted])).toEqual({ count: 1, bytes: 1000 });
});

it('names the cap a variant set breaks, and passes one that fits', () => {
  expect(variantCapProblem([variant()])).toBeUndefined();
  expect(variantCapProblem(Array.from({ length: MAX_VARIANTS + 1 }, () => variant()))).toContain('more than the 6');
  expect(variantCapProblem([variant({ name: 'Huge', size: MAX_VARIANT_BYTES + 1 })])).toContain('Huge');
  const filling = Array.from({ length: 4 }, () => variant({ size: MAX_VARIANT_BYTES }));
  expect(variantCapProblem(filling)).toContain('30 MB');
  // Tombstones are free: their bytes are gone even if their recorded size was large.
  const tombstones = Array.from({ length: 8 }, () => variant({ size: MAX_VARIANT_BYTES, deletedAt: 5 }));
  expect(variantCapProblem(tombstones)).toBeUndefined();
});
