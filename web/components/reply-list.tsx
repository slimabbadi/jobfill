'use client';

import { useMemo, useState } from 'react';
import { Fold, SelectionBar } from '@/components/bulk';
import { ReviewEmail, SUGGESTED } from '@/components/review-email';
import type { Choice } from '@/components/review-email';
import type { AcceptedReply } from '@/lib/bulk';
import { plural, useBulkTask, useIgnore } from '@/components/use-bulk';
import { bulkAcceptRepliesAction, bulkUndoAcceptedRepliesAction } from '@/lib/bulk-actions';
import { useSelection } from '@shared-ui/useSelection';

type Reply = Parameters<typeof ReviewEmail>[0]['email'];
type Jobs = Parameters<typeof ReviewEmail>[0]['jobs'];

/**
 * Replies to check, with the bulk actions. Accepting several at once files each under the job and
 * status shown on its own card, so it is the owner's confirmation, never a guess. A reply with no job
 * chosen, or one word matching reads differently, is left for a look of its own.
 */
export function ReplyList({ emails, jobs }: { emails: Reply[]; jobs: Jobs }) {
  const order = useMemo(() => emails.map((e) => e.id), [emails]);
  const picks = useSelection('replies', order);
  const [chosen, setChosen] = useState<Record<string, Choice>>({});
  const choiceOf = (e: Reply): Choice => chosen[e.id] ?? { jobId: e.jobId ?? '', status: SUGGESTED[e.kind] ?? '' };
  const picked = emails.filter((e) => picks.has(e.id));
  const ready = picked.filter((e) => choiceOf(e).jobId && !e.contradicts);
  const left = picked.length - ready.length;

  const ignoring = useIgnore('pending', (n) => plural(n, 'reply', 'replies'), picks.clear);
  const { busy: accepting, run, show } = useBulkTask();
  const busy = accepting || ignoring.busy;

  const undoAccept = (accepted: AcceptedReply[]) => run(async () => {
    const { restored } = await bulkUndoAcceptedRepliesAction(accepted);
    show(`${plural(restored, 'reply', 'replies')} back in Replies to check.`);
  });

  const accept = () => run(async () => {
    const items = ready.map((e) => ({ emailId: e.id, jobId: choiceOf(e).jobId, status: choiceOf(e).status || null }));
    const { accepted } = await bulkAcceptRepliesAction(items);
    picks.clear();
    const moved = accepted.filter((a) => a.moved).length;
    show(
      `${plural(accepted.length, 'reply', 'replies')} accepted${moved ? `, ${plural(moved, 'status', 'statuses')} changed` : ''}.`,
      accepted.length ? () => undoAccept(accepted) : undefined,
    );
  });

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
          <button type="button" className="btn" disabled={busy} onClick={() => ignoring.ignore(picks.ids, picks.count)}>Ignore {picks.count}</button>
          <button type="button" className="btn primary" disabled={busy || !ready.length} onClick={accept}>Accept {ready.length}</button>
        </SelectionBar>
      )}
    </Fold>
  );
}
