export type Profile = Record<string, string>;

export interface Resume {
  name: string;
  type: string;
  size: number;
  /** base64 data URL, so the file survives in extension storage and in backups */
  dataUrl: string;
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

/** How the work is done. Optional on a job; unset is different from "on-site". */
export const ARRANGEMENTS = ['on-site', 'hybrid', 'remote'] as const;
export type Arrangement = (typeof ARRANGEMENTS)[number];

export const ARRANGEMENT_LABEL: Record<Arrangement, string> = {
  'on-site': 'On-site',
  hybrid: 'Hybrid',
  remote: 'Remote',
};

/** True once the application left the owner's hands: saved and filled are not sent yet. */
export const isSent = (status: Status) => status !== 'saved' && status !== 'filled';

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
