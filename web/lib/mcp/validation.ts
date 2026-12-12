import type { Status } from '@shared/types';
import { calendarDay, dayOf } from '../dates';

/**
 * Issues the MCP server reports next to a job. They never block a change on their own: the owner
 * confirms every write, and a warning here is something to look at before confirming.
 */
export type IssueSeverity = 'warning' | 'notice';

export interface JobIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
}

export interface ValidationJob {
  company: string;
  title: string;
  url: string;
  status: Status;
  appliedAt: Date | null;
}

export interface ValidationEvent {
  status: Status;
  at: Date;
}

export interface ValidationDuplicate {
  id: string;
  company: string;
  title: string;
  matches: 'link' | 'company and role';
}

const DAY = 86_400_000;
const isSent = (status: Status) => status !== 'saved' && status !== 'filled';

/** Calendar days apart, counted from the stored dates rather than from the clock. */
const daysApart = (a: string, b: string) => Math.abs(calendarDay(a).getTime() - calendarDay(b).getTime()) / DAY;

/**
 * What looks inconsistent about one job: a status without its date, history that disagrees with
 * the status, a missing identity or link, and jobs that look like the same posting.
 */
export function jobIssues(
  job: ValidationJob,
  history: ValidationEvent[],
  duplicates: ValidationDuplicate[],
  now = new Date(),
): JobIssue[] {
  const issues: JobIssue[] = [];
  const today = dayOf(now);
  const company = job.company.trim();
  const title = job.title.trim();
  const latest = history.at(-1);

  if (!company && !title) {
    issues.push({
      code: 'missing_identity',
      severity: 'warning',
      message: 'This job has no company and no role, so it is hard to tell apart.',
    });
  } else {
    if (!company) issues.push({ code: 'missing_company', severity: 'notice', message: 'No company is recorded.' });
    if (!title) issues.push({ code: 'missing_title', severity: 'notice', message: 'No role is recorded.' });
  }
  if (!job.url.trim()) {
    issues.push({ code: 'missing_url', severity: 'notice', message: 'No posting link is saved.' });
  }

  if (isSent(job.status) && !job.appliedAt) {
    issues.push({
      code: 'sent_without_date',
      severity: 'warning',
      message: 'The status says this application was sent, but no date sent is recorded.',
    });
  }
  if (!isSent(job.status) && job.appliedAt) {
    issues.push({
      code: 'unsent_with_date',
      severity: 'warning',
      message: 'A date sent is recorded while the job is not marked as sent.',
    });
  }

  if (job.appliedAt && dayOf(job.appliedAt) > today) {
    issues.push({
      code: 'future_applied_date',
      severity: 'warning',
      message: `The date sent (${dayOf(job.appliedAt)}) is in the future.`,
    });
  }
  const futureEvents = history.filter((event) => dayOf(event.at) > today);
  if (futureEvents.length) {
    issues.push({
      code: 'future_status_event',
      severity: 'warning',
      message: `The status history has ${futureEvents.length} entries dated after today.`,
    });
  }

  const appliedEvents = history.filter((event) => event.status === 'applied');
  const firstApplied = appliedEvents.sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  if (job.appliedAt && firstApplied && daysApart(dayOf(job.appliedAt), dayOf(firstApplied.at)) > 1) {
    issues.push({
      code: 'applied_date_mismatch',
      severity: 'warning',
      message:
        `The date sent (${dayOf(job.appliedAt)}) and the first applied status ` +
        `(${dayOf(firstApplied.at)}) disagree.`,
    });
  }

  if (!history.length) {
    issues.push({
      code: 'no_status_history',
      severity: 'notice',
      message: 'No status history is recorded for this job.',
    });
  } else if (latest && latest.status !== job.status) {
    issues.push({
      code: 'status_history_mismatch',
      severity: 'warning',
      message: `The job is ${job.status}, but its latest status history entry is ${latest.status}.`,
    });
  }

  for (const duplicate of duplicates) {
    issues.push({
      code: 'duplicate_candidate',
      severity: 'warning',
      message:
        `Job ${duplicate.id} (${duplicate.company || 'no company'} — ${duplicate.title || 'no role'}) ` +
        `matches this job by ${duplicate.matches}.`,
    });
  }

  return issues;
}
