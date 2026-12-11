import { z } from 'zod';
import { STATUSES } from './types';

export const syncId = z.string().min(1).max(200);
const time = z.number().int().min(0).max(8_640_000_000_000_000);
const status = z.enum(STATUSES);

export const syncApplication = z.object({
  id: syncId,
  company: z.string(),
  title: z.string(),
  location: z.string(),
  url: z.string(),
  urlKey: z.string(),
  source: z.string(),
  status,
  appliedAt: time.optional(),
  createdAt: time,
  updatedAt: time,
  notes: z.string(),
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
