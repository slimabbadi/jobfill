'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { STATUSES } from '@shared/types';
import { requireOwner } from './auth';
import * as bulk from './bulk';
import { db } from './db';

// Like the single actions, these are public endpoints: check who is calling, and what they sent.
const id = z.string().min(1).max(200);
const status = z.enum(STATUSES);
const ids = z.array(id).min(1).max(bulk.MAX_BULK).transform((list) => [...new Set(list)]);
const waiting = z.enum(['pending', 'found']);
const moved = z.object({ id, from: status, to: status, appliedAt: z.number().nullable() });
const accepted = z.object({ emailId: id, jobId: id, previousJobId: id.nullable(), moved: moved.nullable() });
const added = z.object({ ids, jobId: id, created: z.boolean() });
const decisions = z.array(z.object({ emailId: id, jobId: id, status: status.nullable() })).min(1).max(bulk.MAX_BULK);
const groups = z.array(z.object({
  ids,
  company: z.string().trim().min(1).max(200),
  role: z.string().trim().max(300),
})).min(1).max(bulk.MAX_BULK);

const refresh = () => revalidatePath('/', 'layout');

export async function bulkMoveJobsAction(jobIds: string[], to: string) {
  await requireOwner();
  const result = await bulk.moveJobs(db, ids.parse(jobIds), status.parse(to));
  refresh();
  return result;
}

export async function bulkRevertMovesAction(moves: unknown) {
  await requireOwner();
  const result = await bulk.revertMoves(db, z.array(moved).min(1).max(bulk.MAX_BULK).parse(moves));
  refresh();
  return result;
}

export async function bulkDeleteJobsAction(jobIds: string[]) {
  await requireOwner();
  const result = await bulk.deleteJobs(db, ids.parse(jobIds));
  refresh();
  return result;
}

export async function bulkRestoreJobsAction(jobIds: string[]) {
  await requireOwner();
  const result = await bulk.restoreJobs(db, ids.parse(jobIds));
  refresh();
  return result;
}

export async function bulkAcceptRepliesAction(items: unknown) {
  await requireOwner();
  const result = await bulk.acceptReplies(db, decisions.parse(items));
  refresh();
  return result;
}

export async function bulkUndoAcceptedRepliesAction(items: unknown) {
  await requireOwner();
  const result = await bulk.undoAcceptedReplies(db, z.array(accepted).min(1).max(bulk.MAX_BULK).parse(items));
  refresh();
  return result;
}

export async function bulkIgnoreEmailsAction(emailIds: string[], from: string) {
  await requireOwner();
  const result = await bulk.ignoreEmails(db, ids.parse(emailIds), waiting.parse(from));
  refresh();
  return result;
}

export async function bulkRestoreIgnoredAction(emailIds: string[], to: string) {
  await requireOwner();
  const result = await bulk.restoreIgnored(db, ids.parse(emailIds), waiting.parse(to));
  refresh();
  return result;
}

export async function bulkAddFoundAction(items: unknown) {
  await requireOwner();
  const result = await bulk.addFoundGroups(db, groups.parse(items));
  refresh();
  return result;
}

export async function bulkUndoAddedFoundAction(items: unknown) {
  await requireOwner();
  const result = await bulk.undoAddedFound(db, z.array(added).min(1).max(bulk.MAX_BULK).parse(items));
  refresh();
  return result;
}
