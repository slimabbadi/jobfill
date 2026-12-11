import { z } from 'zod';
import { STATUSES } from './types';

export const syncId = z.string().min(1).max(200);
const time = z.number().int().min(0).max(8_640_000_000_000_000);
const status = z.enum(STATUSES);

export const syncApplication = z.object({
  id: syncId,
  // The same limits as the web app's job form.
  company: z.string().max(200),
  title: z.string().max(300),
  location: z.string().max(200),
  url: z.string().max(2000),
  urlKey: z.string().max(2000),
  source: z.string().max(100),
  status,
  appliedAt: time.optional(),
  createdAt: time,
  updatedAt: time,
  notes: z.string().max(20_000),
  history: z.array(z.object({ status, at: time })),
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

export const syncCursor = z.number().int().nonnegative();
export const syncPull = z.object({
  changes: z.array(syncChange),
  cursor: syncCursor,
  more: z.boolean(),
  epoch: z.uuid().optional(),
});
