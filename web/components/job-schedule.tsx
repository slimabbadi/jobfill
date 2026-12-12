'use client';

import { useActionState, useEffect, useState, useTransition } from 'react';
import { ACTIVITY_KINDS, ACTIVITY_LABEL, type ActivityKind } from '@/lib/activity-kind';
import type { FormResult } from '@/lib/actions';
import { addActivityAction, completeActivityAction, deleteActivityAction, reopenActivityAction, saveActivityAction } from '@/lib/actions';
import styles from './job-schedule.module.css';

/** One scheduled item, labels ready to draw; raw day and time keep the edit form honest. */
export interface ScheduleItem {
  id: string;
  kind: ActivityKind;
  day: string;
  time: string | null;
  notes: string;
  done: boolean;
  /** The kind as the owner reads it, with the interview's time of day. */
  label: string;
  /** The day as the owner reads it. */
  when: string;
  /** Past its day and still open, so it needs the owner. */
  over: boolean;
}

/**
 * The owner's schedule for one job: follow-ups, the application deadline, and interviews.
 * Every change here is the owner's own act — completing an item never touches the job's status.
 */
export function JobSchedule({ jobId, closed, today, items }: {
  jobId: string;
  closed: boolean;
  /** Today as a day string, so the add form starts on today in the owner's calendar. */
  today: string;
  items: ScheduleItem[];
}) {
  const [adding, addAction, addBusy] = useActionState<FormResult | null, FormData>(addActivityAction.bind(null, jobId), null);
  const open = items.filter((i) => !i.done);
  return (
    <section className={styles.panel} aria-labelledby="schedule-h">
      <h2 id="schedule-h" className="panel-title">Schedule</h2>
      {closed && open.length > 0 && (
        <p className="hint">This job is closed, so these no longer appear on Today.</p>
      )}
      {items.length > 0 ? (
        <ul className={styles.items}>
          {items.map((item) => <ScheduleRow key={item.id} item={item} />)}
        </ul>
      ) : (
        <p className="hint">
          {closed
            ? 'Nothing scheduled yet. This job is closed, so what you schedule here won’t appear on Today.'
            : 'Nothing scheduled yet. Add a follow-up, a deadline or an interview below.'}
        </p>
      )}
      <ScheduleForm
        action={addAction}
        busy={addBusy}
        today={today}
        submit="Schedule"
        result={adding}
      />
    </section>
  );
}

function ScheduleRow({ item }: { item: ScheduleItem }) {
  const [editing, setEditing] = useState(false);
  const [result, action, busy] = useActionState<FormResult | null, FormData>(saveActivityAction.bind(null, item.id), null);
  const [working, start] = useTransition();
  const [failed, setFailed] = useState(false);

  // A save that landed takes the row back out of edit mode; the list redraws from the server.
  useEffect(() => {
    if (result?.message === 'Rescheduled.') setEditing(false);
  }, [result]);

  if (editing) {
    return (
      <li className={styles.itemEdit}>
        <ScheduleForm
          action={action}
          busy={busy}
          today={item.day}
          item={item}
          submit="Save"
          result={result}
        />
        <button type="button" className="btn quiet" onClick={() => setEditing(false)}>Cancel</button>
      </li>
    );
  }

  const toggle = () =>
    start(async () => {
      setFailed(false);
      try {
        await (item.done ? reopenActivityAction : completeActivityAction)(item.id);
      } catch {
        setFailed(true);
      }
    });

  return (
    <li className={styles.item} data-done={item.done || undefined} data-over={item.over || undefined}>
      <div className={styles.what}>
        <strong>{item.label}</strong>
        <span className={styles.when}>{item.done ? `Done · ${item.when}` : item.when}</span>
        {item.notes && <span className={styles.notes}>{item.notes}</span>}
      </div>
      <div className={styles.actions}>
        <button type="button" className="btn" disabled={working} onClick={toggle}>{item.done ? 'Reopen' : 'Done'}</button>
        {!item.done && <button type="button" className="btn quiet" onClick={() => setEditing(true)}>Edit</button>}
        <button
          type="button"
          className="btn danger"
          disabled={working}
          onClick={() => confirm(`Delete ${item.label}? You can’t undo this.`) && start(() => deleteActivityAction(item.id))}
        >
          Delete
        </button>
      </div>
      {failed && <p role="alert" className="problem">That didn’t save. Check your connection and try again.</p>}
    </li>
  );
}

/** The add and edit form. Today opens it prefilled for a follow-up, so both places schedule the same way. */
export function ScheduleForm({ action, busy, today, item, submit, result }: {
  action: (form: FormData) => void;
  busy: boolean;
  today: string;
  /** Present when the form edits one item instead of adding one. */
  item?: ScheduleItem;
  submit: string;
  result: FormResult | null;
}) {
  const [kind, setKind] = useState<ActivityKind>(item?.kind ?? 'follow-up');
  // A landed add starts the form over; the rows above show what was scheduled.
  useEffect(() => {
    if (!item && result?.message === 'Scheduled.') setKind('follow-up');
  }, [item, result]);
  // A landed edit closes the form, so only what went wrong is worth saying here.
  const problem = item && result?.message === 'Rescheduled.' ? null : result?.message;
  return (
    <form action={action} className={styles.form} key={item ? `${item.id} ${item.day} ${item.time ?? ''} ${item.done}` : 'add'}>
      <label className={`field ${styles.formField}`}><span>Kind</span>
        <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as ActivityKind)}>
          {ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{ACTIVITY_LABEL[k]}</option>)}
        </select>
      </label>
      <label className={`field ${styles.formField}`}><span>{item ? 'Day' : 'When'}</span>
        <input type="date" name="day" defaultValue={item?.day ?? today} required />
      </label>
      <label className={`field ${styles.timeField}`} data-time={kind === 'interview' || undefined}><span>Time of day</span>
        <input type="time" name="time" defaultValue={item?.time ?? ''} disabled={kind !== 'interview'} />
      </label>
      <label className={`field ${styles.formField}`}><span>Notes</span>
        <input type="text" name="notes" defaultValue={item?.notes ?? ''} placeholder="What needs doing" maxLength={2_000} />
      </label>
      <div className={styles.formActions}>
        <p role="status">{problem}</p>
        <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : submit}</button>
      </div>
    </form>
  );
}
