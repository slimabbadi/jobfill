'use client';

import { useMemo, useState, useTransition } from 'react';
import { Fold, SelectionBar } from '@/components/bulk';
import { useNotice } from '@/components/notice';
import { ReviewEmail, SUGGESTED } from '@/components/review-email';
import type { Choice } from '@/components/review-email';
import type { AcceptedReply } from '@/lib/bulk';
import { bulkAcceptRepliesAction, bulkIgnoreEmailsAction, bulkRestoreIgnoredAction, bulkUndoAcceptedRepliesAction } from '@/lib/bulk-actions';
import { useSelection } from '@shared-ui/useSelection';

type Reply = Parameters<typeof ReviewEmail>[0]['email'];
type Jobs = Parameters<typeof ReviewEmail>[0]['jobs'];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const FAILED = 'That didn’t save. Check your connection and try again.';

/**
 * Replies to check, with the bulk actions. Accepting several at once files each under the job and
 * status shown on its own card, so it is the owner's confirmation, never a guess. A reply with no job
 * chosen, or one word matching reads differently, is left for a look of its own.
 */
export function ReplyList({ emails, jobs }: { emails: Reply[]; jobs: Jobs }) {
  const order = useMemo(() => emails.map((e) => e.id), [emails]);
  const picks = useSelection('replies', order);
  const [chosen, setChosen] = useState<Record<string, Choice>>({});
  const [busy, start] = useTransition();
  const show = useNotice();

  const choiceOf = (e: Reply): Choice => chosen[e.id] ?? { jobId: e.jobId ?? '', status: SUGGESTED[e.kind] ?? '' };
  const picked = emails.filter((e) => picks.has(e.id));
  const ready = picked.filter((e) => choiceOf(e).jobId && !e.contradicts);
  const left = picked.length - ready.length;

  function accept() {
    const items = ready.map((e) => ({ emailId: e.id, jobId: choiceOf(e).jobId, status: choiceOf(e).status || null }));
    start(async () => {
      try {
        const { accepted } = await bulkAcceptRepliesAction(items);
        picks.clear();
        const moved = accepted.filter((a) => a.moved).length;
        show(
          `${plural(accepted.length, 'reply', 'replies')} accepted${moved ? `, ${plural(moved, 'status', 'statuses')} changed` : ''}.`,
          accepted.length ? () => undoAccept(accepted) : undefined,
        );
      } catch {
        show(FAILED);
      }
    });
  }

  function undoAccept(accepted: AcceptedReply[]) {
    start(async () => {
      try {
        const { restored } = await bulkUndoAcceptedRepliesAction(accepted);
        show(`${plural(restored, 'reply', 'replies')} back in Replies to check.`);
      } catch {
        show(FAILED);
      }
    });
  }

  function ignore() {
    const ids = picks.ids;
    start(async () => {
      try {
        const { ignored } = await bulkIgnoreEmailsAction(ids, 'pending');
        picks.clear();
        show(`${plural(ignored.length, 'reply', 'replies')} ignored.`, ignored.length ? () => unignore(ignored) : undefined);
      } catch {
        show(FAILED);
      }
    });
  }

  function unignore(ids: string[]) {
    start(async () => {
      try {
        await bulkRestoreIgnoredAction(ids, 'pending');
        show(`${plural(ids.length, 'reply', 'replies')} back in Replies to check.`);
      } catch {
        show(FAILED);
      }
    });
  }

  const everyone = picks.count === emails.length;
  return (
    <Fold
      scope="today"
      id="replies"
      title="Replies to check"
      count={emails.length}
      tools={emails.length > 1 && (
        <span className="group-tools">
          <button type="button" className="btn quiet" onClick={everyone ? picks.clear : picks.selectAll}>
            {everyone ? 'Select none' : 'Select all'}
          </button>
        </span>
      )}
    >
      <div className="replies" aria-busy={busy || undefined} onKeyDown={picks.onKeyDown}>
        {emails.map((e) => (
          <ReviewEmail
            key={e.id}
            email={e}
            jobs={jobs}
            pick={{
              selected: picks.has(e.id),
              onPick: (range) => picks.toggle(e.id, range),
              onChoice: (choice) => setChosen((now) => ({ ...now, [e.id]: choice })),
            }}
          />
        ))}
      </div>
      {picks.count > 0 && (
        <SelectionBar
          label="Selected replies"
          count={picks.count}
          total={emails.length}
          note={left ? `${plural(left, 'reply', 'replies')} won’t be accepted: no job chosen, or flagged. Check those one by one.` : undefined}
          onSelectAll={picks.selectAll}
          onClear={picks.clear}
        >
          <button type="button" className="btn" disabled={busy} onClick={ignore}>Ignore {picks.count}</button>
          <button type="button" className="btn primary" disabled={busy || !ready.length} onClick={accept}>Accept {ready.length}</button>
        </SelectionBar>
      )}
    </Fold>
  );
}
