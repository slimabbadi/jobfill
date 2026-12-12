import type { Status } from '@shared/types';

/** The board's columns. `drop` is the status a job gets when it lands there. */
export const STAGES: { label: string; statuses: Status[]; drop: Status; empty: string }[] = [
  { label: 'To send', statuses: ['saved', 'filled'], drop: 'saved', empty: 'Jobs you’ve saved or started.' },
  { label: 'Applied', statuses: ['applied'], drop: 'applied', empty: 'Sent, waiting to hear back.' },
  { label: 'Interviewing', statuses: ['interviewing'], drop: 'interviewing', empty: 'Calls, interviews and tests.' },
  { label: 'Offer', statuses: ['offer'], drop: 'offer', empty: 'Offers you receive.' },
  { label: 'Rejected', statuses: ['rejected'], drop: 'rejected', empty: 'Rejections, including ones found in your email.' },
];

/** Statuses a job lands in when the search is over; its schedule stops needing the owner. */
export const CLOSED_STATUSES: Status[] = ['rejected', 'withdrawn'];

export const isClosed = (s: Status) => CLOSED_STATUSES.includes(s);

/** Days without an answer before a job is worth following up on. */
export const QUIET_DAYS = 14;
