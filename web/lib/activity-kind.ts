/** What the owner can schedule around a job. Pure data, safe to import anywhere. */
export const ACTIVITY_KINDS = ['follow-up', 'deadline', 'interview'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** What each kind is called on screen. */
export const ACTIVITY_LABEL: Record<ActivityKind, string> = {
  'follow-up': 'Follow-up',
  deadline: 'Application deadline',
  interview: 'Interview',
};
