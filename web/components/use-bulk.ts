'use client';

import { useTransition } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import type { Selection } from '@shared-ui/useSelection';
import { duringListMutation } from '@/components/use-list-view';
import { useNotice } from '@/components/notice';
import type { AddedFound, FoundGroup, MovedJob, Waiting } from '@/lib/bulk';
import {
  bulkAddFoundAction, bulkDeleteJobsAction, bulkIgnoreEmailsAction, bulkMoveJobsAction, bulkRestoreIgnoredAction,
  bulkRestoreJobsAction, bulkRevertMovesAction, bulkUndoAddedFoundAction,
} from '@/lib/bulk-actions';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Runs a bulk action as a transition, and says so when it fails. */
export function useBulkTask() {
  const [busy, start] = useTransition();
  const show = useNotice();
  const run = (task: () => Promise<void>) =>
    start(async () => {
      try {
        await duringListMutation(task);
      } catch {
        show('That didn’t save. Check your connection and try again.', undefined, { failed: true });
      }
    });
  return { busy, run, show };
}

/** Sets emails aside from one list, and puts them back on Undo. */
export function useIgnore(from: Waiting, name: (n: number) => string, onDone: () => void) {
  const { busy, run, show } = useBulkTask();
  const restore = (ids: string[]) => run(async () => {
    await bulkRestoreIgnoredAction(ids, from);
    show('Brought them back.');
  });
  const ignore = (ids: string[], count: number) => run(async () => {
    const { ignored } = await bulkIgnoreEmailsAction(ids, from);
    onDone();
    show(`${name(count)} ignored.`, ignored.length ? () => restore(ignored) : undefined);
  });
  return { busy, ignore };
}

/** Adds found applications to the board, and takes them off again on Undo. */
export function useAddFound(onDone: () => void) {
  const { busy, run, show } = useBulkTask();
  const takeOff = (added: AddedFound[]) => run(async () => {
    const { restored } = await bulkUndoAddedFoundAction(added);
    show(`Took ${plural(restored, 'application')} off the board again.`);
  });
  const add = (groups: FoundGroup[], to: string) => run(async () => {
    const { added } = await bulkAddFoundAction(groups);
    onDone();
    show(`${plural(added.length, 'application')} added to ${to}.`, added.length ? () => takeOff(added) : undefined);
  });
  return { busy, add };
}

type Optimistic = (change: { ids: string[]; status: Status | 'deleted' }) => void;

/** Moving and deleting the picked jobs on the board, each with Undo. `show` the change at once with `optimistic`. */
export function useJobBulk(picks: Selection, optimistic: Optimistic) {
  const { busy, run, show } = useBulkTask();

  const undoMoves = (moved: MovedJob[]) => run(async () => {
    for (const from of new Set(moved.map((m) => m.from))) {
      optimistic({ ids: moved.filter((m) => m.from === from).map((m) => m.id), status: from });
    }
    const { reverted } = await bulkRevertMovesAction(moved);
    show(reverted ? `Moved ${plural(reverted, 'job')} back.` : 'Nothing moved back: those jobs were moved again.');
  });

  const moveSelected = (to: Status) => {
    const ids = picks.ids;
    return run(async () => {
      optimistic({ ids, status: to });
      const { moved } = await bulkMoveJobsAction(ids, to);
      picks.clear();
      if (!moved.length) return show(`Nothing moved: ${ids.length === 1 ? 'it is' : 'they are'} already in ${STATUS_LABEL[to]}, or deleted.`);
      const skipped = ids.length - moved.length;
      show(`${plural(moved.length, 'job')} moved to ${STATUS_LABEL[to]}.${skipped ? ` ${skipped} skipped.` : ''}`, () => undoMoves(moved));
    });
  };

  const restoreDeleted = (ids: string[]) => run(async () => {
    const { restored } = await bulkRestoreJobsAction(ids);
    show(restored.length ? `Brought back ${plural(restored.length, 'job')}.` : 'Those jobs were added again, so nothing came back.');
  });

  const deleteSelected = () => {
    const ids = picks.ids;
    if (!confirm(`Delete ${plural(ids.length, 'job')}? You can undo this right after.`)) return;
    return run(async () => {
      optimistic({ ids, status: 'deleted' });
      const { deleted } = await bulkDeleteJobsAction(ids);
      picks.clear();
      if (deleted.length) show(`${plural(deleted.length, 'job')} deleted.`, () => restoreDeleted(deleted));
    });
  };

  return { busy, moveSelected, deleteSelected };
}
