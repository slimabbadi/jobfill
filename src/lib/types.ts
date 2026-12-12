export type Profile = Record<string, string>;

export interface Resume {
  name: string;
  type: string;
  size: number;
  /** base64 data URL, so the file survives in extension storage and in backups */
  dataUrl: string;
}

/**
 * One résumé the owner keeps for different kinds of application. The metadata is stored with the rest of
 * the store; the bytes live under their own `variant:<id>` key, so renaming one never rewrites a PDF.
 */
export interface ResumeVariant {
  /** `crypto.randomUUID()`, created once and never reused; a rename or a replacement keeps it */
  id: string;
  /** "Backend, English" */
  name: string;
  /** Optional, local only */
  note?: string;
  /** From the file the owner picked */
  fileName: string;
  type: string;
  size: number;
  createdAt: number;
  updatedAt: number;
  /** A tombstone: the bytes are gone, the name stays so a past link still reads */
  deletedAt?: number;
}

/** Which résumé variant an application was sent with, and how that record was made or corrected. */
export interface VariantLink {
  variantId: string;
  /** When this application was linked */
  at: number;
  /** Picked at fill time, or assumed as the last choice */
  source: 'chosen' | 'default';
  /** Owner corrections, oldest first. Never part of the job's `history`, which Analytics counts. */
  corrections: { from?: string; to: string; at: number }[];
}

export interface SavedAnswer {
  id: string;
  question: string;
  answer: string;
  /** Company of the application the answer was learned from, if any */
  learnedFrom?: string;
  updatedAt: number;
}

export const STATUSES = ['saved', 'filled', 'applied', 'interviewing', 'offer', 'rejected', 'withdrawn'] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  saved: 'Saved',
  filled: 'Filled, not sent',
  applied: 'Applied',
  interviewing: 'Interviewing',
  offer: 'Offer',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

export interface Application {
  id: string;
  company: string;
  title: string;
  location: string;
  url: string;
  /** Normalised posting URL used to spot duplicates */
  urlKey: string;
  /** Detected applicant tracking system, e.g. "Greenhouse" */
  source: string;
  status: Status;
  appliedAt?: number;
  createdAt: number;
  updatedAt: number;
  notes: string;
  history: { status: Status; at: number }[];
}

export interface Settings {
  enabled: boolean;
  dailyGoal: number;
  showFloatingButton: boolean;
  overwriteFilled: boolean;
  learnAnswers: boolean;
  autoBackup: boolean;
  lastBackupAt?: number;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  dailyGoal: 5,
  showFloatingButton: true,
  overwriteFilled: false,
  learnAnswers: true,
  autoBackup: true,
};

export interface JobInfo {
  company: string;
  title: string;
  location: string;
  url: string;
  urlKey: string;
  source: string;
}

/** Everything the fill engine needs, loaded once per fill. */
export interface FillData {
  profile: Profile;
  answers: SavedAnswer[];
  resume?: Resume;
  coverLetter?: Resume;
  overwrite: boolean;
}

export type Message =
  | { type: 'fill' }
  | { type: 'page-info' }
  | { type: 'mark-applied' }
  | { type: 'save-job' }
  | { type: 'open-panel' }
  /** Content script to background: inject the on-demand panel script into this tab's top frame. */
  | { type: 'panel-script' };

/** Where a filled value came from. Labels only: the fill report never carries the value itself. */
export type FillSource =
  | { kind: 'profile'; key: string }
  | { kind: 'answer'; learnedFrom?: string }
  | { kind: 'resume' }
  | { kind: 'coverLetter' };

export type FillOutcome = 'filled' | 'leftAlone' | 'failed' | 'awaitingConfirmation';

/** One field's part in a fill, for the panel's transient "Last fill" summary. */
export interface FillFieldResult {
  /** The field's label as the page showed it */
  label: string;
  source: FillSource;
  outcome: FillOutcome;
  /** Plain-language explanation for a field Jobfill left or couldn't fill */
  reason?: string;
}

export interface FillReport {
  filled: number;
  needsYou: number;
  /** One entry per field Jobfill had a value for, in page order. fillPage always sets it. */
  fields?: FillFieldResult[];
}

export interface PageInfo {
  job: JobInfo;
  hasForm: boolean;
  existing?: Application;
}
