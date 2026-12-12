import Link from 'next/link';
import { Fold } from '@/components/bulk';
import { SCHEDULE_AHEAD } from '@/lib/activities';
import styles from './today-schedule.module.css';

/** One scheduled item on Today, drawn ready: labels and dates are the server's to compute. */
export interface ScheduleRow {
  id: string;
  jobId: string;
  day: string;
  /** The kind as the owner reads it, with the interview's time of day. */
  label: string;
  /** The job it belongs to, as on the board. */
  job: string;
  notes: string;
  when: string;
  over: boolean;
}

/**
 * The schedule on Today: every overdue item, today's, and the next seven days. Rows link to
 * the job, where the owner completes, reschedules or deletes them. Nothing changes here.
 */
export function TodaySchedule({ today, rows }: { today: string; rows: ScheduleRow[] }) {
  if (!rows.length) return null;
  const groups = [
    { id: 'overdue', title: 'Overdue', rows: rows.filter((r) => r.day < today) },
    { id: 'today', title: 'Today', rows: rows.filter((r) => r.day === today) },
    { id: 'upcoming', title: `Next ${SCHEDULE_AHEAD} days`, rows: rows.filter((r) => r.day > today) },
  ].filter((g) => g.rows.length);

  return (
    <Fold scope="today" id="schedule" title="Schedule" count={rows.length}
      hint="Open a job to complete an item, reschedule it, or take it off the list.">
      <div className={styles.groups}>
        {groups.map((group) => (
          <div key={group.id} className={styles.group}>
            <h4 className={styles.groupTitle}>{group.title} <span className="count">{group.rows.length}</span></h4>
            <ul className="list">
              {group.rows.map((row) => (
                <li key={row.id}>
                  <Link href={`/jobs/${row.jobId}`} className="line">
                    <span className="who">
                      <strong>{row.label}</strong>
                      <span>{[row.job, row.notes].filter(Boolean).join(' — ')}</span>
                    </span>
                    <span className={styles.when} data-over={row.over || undefined}>{row.when}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Fold>
  );
}
