import { z } from 'zod/mini';
import { STATUSES } from './types';

export const syncId = z.string().check(z.minLength(1), z.maxLength(200));
const time = z.int().check(z.minimum(0), z.maximum(8_640_000_000_000_000));
const status = z.enum(STATUSES);

export const syncApplication = z.object({
  id: syncId,
  // The same limits as the web app's job form.
  company: z.string().check(z.maxLength(200)),
  title: z.string().check(z.maxLength(300)),
  location: z.string().check(z.maxLength(200)),
  url: z.string().check(z.maxLength(2000)),
  urlKey: z.string().check(z.maxLength(2000)),
  source: z.string().check(z.maxLength(100)),
  status,
  appliedAt: z.optional(time),
  createdAt: time,
  updatedAt: time,
  notes: z.string().check(z.maxLength(20_000)),
  history: z.array(z.object({ status, at: time })),
  /**
   * Set only on a push that takes back a status change: the exact event it undid. The server
   * removes that event while it is still the newest one; an older server ignores the field.
   */
  undid: z.optional(z.object({ status, at: time })),
});

export const syncMutation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('upsert'), job: syncApplication }),
  z.object({ kind: z.literal('status'), id: syncId, status, updatedAt: time }),
  z.object({ kind: z.literal('delete'), id: syncId, updatedAt: time }),
]);
export type SyncMutation = z.infer<typeof syncMutation>;

export const syncChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('upsert'), job: syncApplication }),
  z.object({ kind: z.literal('delete'), id: syncId }),
]);
export type SyncChange = z.infer<typeof syncChange>;

export const syncCursor = z.int().check(z.nonnegative());
export const syncPull = z.object({
  changes: z.array(syncChange),
  cursor: syncCursor,
  more: z.boolean(),
  epoch: z.optional(z.uuid()),
});
