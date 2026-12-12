'use client';

import Link from 'next/link';
import { useOptimistic, useState, useTransition } from 'react';
import type { Status } from '@shared/types';
import { ARRANGEMENT_LABEL, STATUS_LABEL, STATUSES } from '@shared/types';
import { JOB_SORTS, filterItems, hasFilters, sortItems, sourceLabel } from '@shared/list-view';
import { Highlight, ListControls, listOptions } from '@shared-ui/ListControls';
import { useListView } from '@/components/use-list-view';
import type { jobCard } from '@/lib/jobs';
import { Icon } from '@shared-ui/icons';
import { PickBox, SelectionBar } from '@/components/bulk';
import { ShowMore, useListExpansion } from '@/components/list-expansion';
import { useNotice } from '@/components/notice';
import { plural, useAddFound, useIgnore, useJobBulk } from '@/components/use-bulk';
import { addFoundAction, ignoreFoundAction, setStatusAction } from '@/lib/actions';
import { STAGES } from '@/lib/stages';
import { useDisclosure } from '@/lib/use-disclosure';
import { useMediaQuery } from '@/lib/use-media-query';
import { useSelection } from '@shared-ui/useSelection';

type Card = ReturnType<typeof jobCard> & { when: string; quiet: boolean };

/** A rejection found in the mail for a company with no job on the board yet. */
interface FoundRejection {
  key: string;
  ids: string[];
  company: string;
  role: string;
  title: string;
  subject: string;
  text: string[];
  status: Status;
  source: string;
  receivedAt: number;
  updatedAt: number;
  hasReplies: boolean;
  disputed: boolean;
  when: string;
}

export function Board({ jobs, rejections, timeZone }: { jobs: Card[]; rejections: FoundRejection[]; timeZone: string }) {
  const [shown, move] = useOptimistic(jobs, (list, next: { ids: string[]; status: Status | 'deleted' }) =>
    next.status === 'deleted'
      ? list.filter((j) => !next.ids.includes(j.id))
      : list.map((j) => (next.ids.includes(j.id) ? { ...j, status: next.status as Status } : j)),
  );
  const [moving, start] = useTransition();
  const { view, update, busy: viewBusy } = useListView();
  const [stage, setStage] = useState(1);
  const [over, setOver] = useState<number | null>(null);
  const show = useNotice();
  const folds = useDisclosure('board');
  const expansion = useListExpansion();
  const phone = useMediaQuery('(max-width: 760px)');
  const canFold = useMediaQuery('(min-width: 1101px)');

  function change(job: Card, status: Status, canUndo = true) {
    if (job.status === status) return;
    start(async () => {
      move({ ids: [job.id], status });
      try {
        await setStatusAction(job.id, status);
        show(
          `${job.company || 'Job'} moved to ${STATUS_LABEL[status]}.`,
          canUndo ? () => change({ ...job, status }, job.status, false) : undefined,
        );
      } catch {
        show(`${job.company || 'The job'} couldn’t be moved. Check your connection and try again.`, undefined, { failed: true });
      }
    });
  }

  const filtered = hasFilters(view);
  const found = sortItems(filterItems(shown, view, { timeZone }), view.sort);
  const withdrawn = found.filter((j) => j.status === 'withdrawn');
  const fromMail = sortItems(filterItems(rejections, view, { timeZone }), view.sort);
  const folded = (label: string) => !folds.isOpen(label);
  const withdrawnOpen = filtered || folds.isOpen('withdrawn', false);

  const stageLists = STAGES.map((s) => {
    const cards = found.filter((j) => s.statuses.includes(j.status));
    const mail = s.drop === 'rejected' ? fromMail : [];
    const limit = expansion.limit(s.drop);
    return {
      ...s, total: cards.length + mail.length, jobIds: cards.map((j) => j.id),
      cards: cards.slice(0, limit), mail: mail.slice(0, Math.max(0, limit - cards.length)),
    };
  });
  const shownWithdrawn = withdrawn.slice(0, expansion.limit('withdrawn'));
  const visibleStages = (phone ? [stageLists[stage]] : stageLists).filter((s) => !canFold || !folded(s.label));
  const jobOrder = [
    ...visibleStages.flatMap((s) => s.cards),
    ...(withdrawnOpen ? shownWithdrawn : []),
  ].map((j) => j.id);
  const mailOrder = visibleStages.flatMap((s) => s.mail.map((r) => r.key));
  const picks = useSelection('board-jobs', jobOrder);
  const mailPicks = useSelection('board-found', mailOrder);

  const bulk = useJobBulk(picks, move);
  const pickedMail = fromMail.filter((r) => mailPicks.has(r.key));
  const namedMail = pickedMail.filter((r) => r.company);
  const addMail = useAddFound(mailPicks.clear);
  const ignoreMail = useIgnore('found', (n) => plural(n, 'application'), mailPicks.clear);

  const foldedAll = STAGES.every((s) => folded(s.label));
  const columns = STAGES.map((s) => (folded(s.label) ? '48px' : 'minmax(0, 1fr)')).join(' ');

  return (
    <>
      <div className="topbar">
        <h1 className="crumb">Jobs <span className="count">{shown.length}</span></h1>
        <div className="topbar-actions">
          <button type="button" className="btn quiet fold-wide" onClick={() => folds.setMany(STAGES.map((s) => s.label), foldedAll)}>
            {foldedAll ? 'Expand all' : 'Collapse all'}
          </button>
        </div>
      </div>

      <div className="content wide board-content" data-selecting={picks.count + mailPicks.count > 0 || undefined} onKeyDown={picks.onKeyDown}>
        <ListControls label="Search jobs" placeholder="Search company, role or place" view={view} update={update}
          count={found.length + fromMail.length} total={shown.length + rejections.length} noun="jobs"
          busy={moving || viewBusy}
          statuses={STATUSES} dates={['applied', 'activity', 'received']}
          sources={listOptions([...jobs, ...rejections].map((j) => sourceLabel(j.source)))}
          companies={listOptions([...jobs, ...rejections].map((j) => j.company))}
          tags={listOptions(jobs.flatMap((j) => j.tags))}
          sorts={[...JOB_SORTS, 'received', 'received-oldest']} defaultSort="Recently updated"
          flags={['replies', 'disputed', 'unnamed', 'favourite']} />
        <div className="stage-tabs" role="group" aria-label="Stage">
          {stageLists.map((s, i) => (
            <button key={s.label} type="button" aria-pressed={stage === i} onClick={() => setStage(i)}>
              {s.label} <span className="count">{s.total}</span>
            </button>
          ))}
        </div>

        <div className="board" style={{ '--cols': columns } as React.CSSProperties}>
          {stageLists.map((s, i) => {
            const { cards, mail } = s;
            const listId = `board-${s.drop}`;
            // Every job in the column, including the ones a preview hides.
            const inColumn = s.jobIds;
            const picked = inColumn.filter(picks.has).length;
            const all = picked === inColumn.length;
            return (
              <section
                key={s.label}
                aria-label={s.label}
                data-current={stage === i || undefined}
                data-over={over === i || undefined}
                data-folded={folded(s.label) || undefined}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(i);
                }}
                onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const job = shown.find((j) => j.id === e.dataTransfer.getData('text/plain'));
                  if (!job || s.statuses.includes(job.status)) return;
                  // Dragging one of several picked cards takes them all.
                  if (picks.has(job.id) && picks.count > 1) bulk.moveSelected(s.drop);
                  else change(job, s.drop);
                }}
              >
                <div className="column-tools">
                  {inColumn.length > 1 && (
                    <PickBox
                      checked={all}
                      partly={picked > 0}
                      label={`Select all in ${s.label}`}
                      onPick={() => {
                        if (all) return picks.set(picks.ids.filter((id) => !inColumn.includes(id)));
                        // Only drawn cards stay picked, so show the whole column before picking it.
                        if (cards.length < inColumn.length) expansion.toggle(s.drop);
                        picks.set([...new Set([...picks.ids, ...inColumn])]);
                      }}
                    />
                  )}
                  <button type="button" className="col-fold" aria-expanded={!folded(s.label)} aria-label={`${s.label} column`} onClick={() => folds.setOpen(s.label, folded(s.label))}>
                    <Icon name="chevron" />
                  </button>
                </div>
                <h2 className={`column-head s-${s.drop}`}>{s.label} <span className="count">{s.total}</span></h2>
                {s.total === 0 && <p className="column-empty">{filtered ? 'No matches in this stage.' : s.empty}</p>}
                <div id={listId}>
                  <ul>{cards.map((j) => <JobCard key={j.id} query={view.query} job={j} onChange={change} selected={picks.has(j.id)} onPick={picks.toggle} />)}</ul>
                  {mail.length > 0 && (
                    <>
                      <p className="column-note">From your email, not on the board yet</p>
                      <ul onKeyDown={mailPicks.onKeyDown}>{mail.map((r) => <FoundCard key={r.key} query={view.query} rejection={r} selected={mailPicks.has(r.key)} onPick={mailPicks.toggle} />)}</ul>
                    </>
                  )}
                </div>
                <ShowMore listId={listId} total={s.total} expanded={expansion.isExpanded(s.drop)} onToggle={() => expansion.toggle(s.drop)} />
              </section>
            );
          })}
        </div>

        {withdrawn.length > 0 && (
          <details
            className="closed"
            open={withdrawnOpen}
            onToggle={(e) => {
              // A search opens it without the owner choosing to.
              if (!filtered && e.currentTarget.open !== folds.isOpen('withdrawn', false)) folds.setOpen('withdrawn', e.currentTarget.open);
            }}
          >
            <summary><Icon name="chevron" />Withdrawn <span className="count">{withdrawn.length}</span></summary>
            <ul id="board-withdrawn">{shownWithdrawn.map((j) => <JobCard key={j.id} query={view.query} job={j} onChange={change} selected={picks.has(j.id)} onPick={picks.toggle} />)}</ul>
            <ShowMore listId="board-withdrawn" total={withdrawn.length} expanded={expansion.isExpanded('withdrawn')} onToggle={() => expansion.toggle('withdrawn')} />
          </details>
        )}
      </div>

      {picks.count > 0 && (
        <SelectionBar label="Selected jobs" count={picks.count} total={jobOrder.length} onSelectAll={picks.selectAll} onClear={picks.clear}>
          <select aria-label="Move selected jobs to" value="" disabled={bulk.busy} onChange={(e) => bulk.moveSelected(e.target.value as Status)}>
            <option value="" disabled>Move to…</option>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <button type="button" className="btn" disabled={bulk.busy} onClick={() => bulk.moveSelected('rejected')}>Mark rejected</button>
          <button type="button" className="btn danger" disabled={bulk.busy} onClick={bulk.deleteSelected}>Delete {picks.count}</button>
        </SelectionBar>
      )}
      {mailPicks.count > 0 && (
        <SelectionBar
          label="Selected rejections from your email"
          count={mailPicks.count}
          total={mailOrder.length}
          note={namedMail.length < pickedMail.length ? `${plural(pickedMail.length - namedMail.length, 'one has', 'ones have')} no company name yet. Name them on Today first.` : undefined}
          onSelectAll={mailPicks.selectAll}
          onClear={mailPicks.clear}
        >
          <button type="button" className="btn" disabled={ignoreMail.busy} onClick={() => ignoreMail.ignore(pickedMail.flatMap((r) => r.ids), pickedMail.length)}>Ignore {mailPicks.count}</button>
          <button type="button" className="btn primary" disabled={addMail.busy || !namedMail.length} onClick={() => addMail.add(namedMail.map((r) => ({ ids: r.ids, company: r.company, role: r.role })), 'Rejected')}>Add {namedMail.length}</button>
        </SelectionBar>
      )}
    </>
  );
}

interface Pickable {
  selected: boolean;
  onPick: (key: string, range: boolean) => void;
}

function JobCard({ job, query, onChange, selected, onPick }: { job: Card; query: string; onChange: (job: Card, status: Status) => void } & Pickable) {
  return (
    <li className="card" draggable data-pickable data-selected={selected || undefined} onDragStart={(e) => e.dataTransfer.setData('text/plain', job.id)}>
      <Link href={`/jobs/${job.id}`} draggable={false}>
        <strong>
          {job.favourite && <span className="card-star" role="img" aria-label="Favourite">★</span>}
          <Highlight text={job.company || 'Unknown company'} query={query} />
        </strong>
        <span><Highlight text={job.title || 'Untitled role'} query={query} /></span>
        {job.location && <span className="card-place"><Highlight text={job.location} query={query} /></span>}
        {(job.arrangement || job.salary) && (
          <span className="card-meta">
            {[job.arrangement ? ARRANGEMENT_LABEL[job.arrangement] : '', job.salary].filter(Boolean).join(' · ')}
          </span>
        )}
        {job.tags.length > 0 && (
          <span className="card-tags">{job.tags.map((tag) => <span key={tag}>{tag}</span>)}</span>
        )}
      </Link>
      <div className="card-foot">
        <span className={`status-select s-${job.status}`}>
          <select aria-label={`Status of ${job.company || job.title}`} value={job.status} onChange={(e) => onChange(job, e.target.value as Status)}>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </span>
        <span className="when" data-quiet={(job.quiet && job.status === 'applied') || undefined}>{job.when}</span>
      </div>
      <PickBox checked={selected} label={`Select ${job.company || job.title || 'job'}`} onPick={(range) => onPick(job.id, range)} />
    </li>
  );
}

function FoundCard({ rejection, query, selected, onPick }: { rejection: FoundRejection; query: string } & Pickable) {
  const ids = rejection.ids.map((id) => <input key={id} type="hidden" name="id" value={id} />);
  return (
    <li className="card found-card" data-pickable data-selected={selected || undefined}>
      <div className="found-body">
        <strong><Highlight text={rejection.company || 'Unknown company'} query={query} /></strong>
        <span><Highlight text={rejection.role || rejection.subject} query={query} /></span>
      </div>
      <div className="card-foot">
        <span className="when">{rejection.when}</span>
        <span className="found-actions">
          <form action={ignoreFoundAction}>{ids}<button type="submit" className="btn quiet">Ignore</button></form>
          {rejection.company ? (
            <form action={addFoundAction}>
              {ids}
              <input type="hidden" name="company" value={rejection.company} />
              <input type="hidden" name="role" value={rejection.role} />
              <button type="submit" className="btn">Add</button>
            </form>
          ) : (
            <Link href="/#found" className="btn">Name it</Link>
          )}
        </span>
      </div>
      <PickBox checked={selected} label={`Select ${rejection.company || 'application'} from your email`} onPick={(range) => onPick(rejection.key, range)} />
    </li>
  );
}
