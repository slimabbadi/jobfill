import { browser } from 'wxt/browser';
import type {
  Application, JobInfo, Profile, Resume, ResumeVariant, SavedAnswer, Settings, Status, VariantLink,
} from './types';
import { DEFAULT_SETTINGS, STATUSES } from './types';
import type { SyncMutation } from './sync-protocol';
import { norm } from './text';

/**
 * The local copy stays in this browser even when job sync is enabled.
 * Keys are split so saving a profile doesn't rewrite the (possibly large) resume, and so the résumé
 * variants' metadata (here) never drags their files (each under its own `variant:<id>` key) along.
 */
export interface Shape {
  profile: Profile;
  resume: Resume | null;
  /** Anschreiben: German applications often require one as a separate upload */
  coverLetter: Resume | null;
  /** Metadata only: the bytes are under `variant:<id>`, so `getAll()` stays small. */
  variants: ResumeVariant[];
  /** Which variant each application was sent with, by application id. Local only: never in a sync payload. */
  variantLinks: Record<string, VariantLink>;
  answers: SavedAnswer[];
  applications: Application[];
  settings: Settings;
}

const DEFAULTS: Shape = {
  profile: {},
  resume: null,
  coverLetter: null,
  variants: [],
  variantLinks: {},
  answers: [],
  applications: [],
  settings: DEFAULT_SETTINGS,
};

/** Restored or older data can hold numbers or nulls; everything that reads a profile expects text. */
function cleanProfile(value: unknown): Profile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, v]) => {
    if (typeof v === 'string') return [[key, v]];
    return typeof v === 'number' && Number.isFinite(v) ? [[key, String(v)]] : [];
  }));
}

async function get<K extends keyof Shape>(key: K): Promise<Shape[K]> {
  const result = await browser.storage.local.get(key);
  const value = result[key] as Shape[K] | undefined;
  if (key === 'profile') return cleanProfile(value) as Shape[K];
  if (key === 'settings') return { ...DEFAULT_SETTINGS, ...(value as Settings | undefined) } as Shape[K];
  return value ?? structuredClone(DEFAULTS[key]);
}

async function set<K extends keyof Shape>(key: K, value: Shape[K]): Promise<void> {
  await browser.storage.local.set({ [key]: value });
}

export const id = () => crypto.randomUUID();

export const getProfile = () => get('profile');
/**
 * Write only the fields given, so edits made elsewhere meanwhile (the side panel, another tab) are kept. The
 * background merges them in its write queue, so two pages saving at once or a backup restore can't drop a field.
 */
export async function updateProfile(fields: Profile): Promise<void> {
  await browser.runtime.sendMessage({ type: 'update-profile', fields });
}
/** Background only: call it through the write queue (`updateLocalProfile`), never from a page. */
export const mergeProfile = async (fields: unknown) => set('profile', { ...(await getProfile()), ...cleanProfile(fields) });
export const getResume = () => get('resume');
export const saveResume = (r: Resume | null) => set('resume', r);
export const getCoverLetter = () => get('coverLetter');
export const saveCoverLetter = (r: Resume | null) => set('coverLetter', r);
export const getAnswers = () => get('answers');
/** Background only: pages change answers with `editAnswer`, so the write queue can merge them. */
export const saveAnswers = (a: SavedAnswer[]) => set('answers', a);
export const getVariants = () => get('variants');
export const getVariantLinks = () => get('variantLinks');
/** A variant's bytes, beside the profile rather than inside it: one key per variant. */
export const variantFileKey = (variantId: string) => `variant:${variantId}`;
export async function getVariantFile(variantId: string): Promise<Resume | null> {
  const key = variantFileKey(variantId);
  const value = (await browser.storage.local.get(key))[key] as Resume | undefined;
  return value ?? null;
}
export const getApplications = () => get('applications');
export const getSettings = () => get('settings');
/** Background only: pages change settings with `updateSettings`, so the write queue can merge them. */
export const saveSettings = (s: Settings) => set('settings', s);

/**
 * Change only the settings given. The background merges them in its write queue, so a backup being marked done
 * while the Settings page or the popup saves a switch keeps both.
 */
export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  await browser.runtime.sendMessage({ type: 'update-settings', patch });
}

export async function getAll(): Promise<Shape> {
  const [profile, resume, coverLetter, variants, variantLinks, answers, applications, settings] = await Promise.all([
    getProfile(),
    getResume(),
    getCoverLetter(),
    getVariants(),
    getVariantLinks(),
    getAnswers(),
    getApplications(),
    getSettings(),
  ]);
  return { profile, resume, coverLetter, variants, variantLinks, answers, applications, settings };
}

/**
 * A backup as read from a file. The background checks its job list and its variant data before restoring
 * anything, and lays its settings over the current ones without changing when the last backup was made.
 * `variants` arrives with each variant's file nested; the background validates it and splits the bytes out.
 */
export type Backup = Omit<Shape, 'applications' | 'settings' | 'variants' | 'variantLinks'> & {
  applications: unknown;
  settings: unknown;
  variants?: unknown;
  variantLinks?: unknown;
};

/** What a restore put back, so Settings can say so without re-reading storage. */
export interface RestoreCounts {
  applications: number;
  answers: number;
  variants: number;
  links: number;
}

type RestoreReply = { ok: true; counts: RestoreCounts } | { ok: false; error: string };

export async function replaceAll(data: Backup): Promise<RestoreCounts> {
  const result: RestoreReply | undefined = await browser.runtime.sendMessage({ type: 'restore-backup', data });
  if (!result?.ok) throw new Error(result?.error ?? 'Your backup couldn’t be restored. Try again.');
  return result.counts;
}

/** Re-run `fn` whenever any stored key changes (from this page, the popup, or a tab). */
export function onChange(fn: () => void): () => void {
  const listener = (changes: Record<string, unknown>, area: string) => {
    if (area === 'local' && Object.keys(DEFAULTS).some((key) => key in changes)) fn();
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

function sameJob(a: Application, job: Pick<JobInfo, 'urlKey' | 'company' | 'title'>): boolean {
  if (job.urlKey && a.urlKey === job.urlKey) return true;
  return !!job.company && !!job.title && norm(a.company) === norm(job.company) && norm(a.title) === norm(job.title);
}

export function findApplication(apps: Application[], job: Pick<JobInfo, 'urlKey' | 'company' | 'title'>) {
  return apps.find((a) => sameJob(a, job));
}

const rank = (s: Status) => STATUSES.indexOf(s);

export type ApplicationEdit =
  /** `variantId` is the variant the owner picked for this application, if any; see `linkFor`. */
  | { kind: 'record'; job: JobInfo; status: Status; variantId?: string }
  | { kind: 'add'; job: Application }
  | { kind: 'update'; id: string; patch: Partial<Application> }
  | { kind: 'delete'; id: string };

export const recordJob = (job: JobInfo, status: Status, variantId?: string): Promise<Application> =>
  browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'record', job, status, variantId } });

export const addApplication = (job: Application): Promise<Application> =>
  browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'add', job } });

export async function updateApplication(id: string, patch: Partial<Application>): Promise<void> {
  await browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'update', id, patch } });
}

export async function deleteApplication(id: string): Promise<void> {
  await browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'delete', id } });
}

export function editApplications(apps: Application[], edit: ApplicationEdit): {
  apps: Application[]; job?: Application; change?: SyncMutation;
  /** A record created this application or moved its status forward, so this is an application event now. */
  recorded?: boolean;
} {
  const existing = 'job' in edit
    ? findApplication(apps, edit.job)
    : apps.find((a) => a.id === edit.id);
  const now = Math.max(Date.now(), existing ? existing.updatedAt + 1 : 0);

  if (edit.kind === 'delete') {
    if (!existing) return { apps };
    return {
      apps: apps.filter((a) => a.id !== edit.id),
      change: { kind: 'delete', id: edit.id, updatedAt: now },
    };
  }
  if (edit.kind === 'add' && existing) return { apps, job: existing };
  if (edit.kind === 'update' && !existing) return { apps };

  let job: Application;
  let recorded = false;
  if (edit.kind === 'add') {
    job = edit.job;
  } else if (edit.kind === 'update' && existing) {
    job = { ...existing, ...edit.patch, updatedAt: now };
    if (edit.patch.status && edit.patch.status !== existing.status) {
      job.history = [...existing.history, { status: edit.patch.status, at: now }];
      if (edit.patch.status === 'applied' && !job.appliedAt) job.appliedAt = now;
      if (edit.patch.status === 'saved' || edit.patch.status === 'filled') job.appliedAt = undefined;
    }
  } else if (edit.kind === 'record') {
    if (existing) {
      // Filling a form you already sent must not demote that application.
      const forward = rank(edit.status) > rank(existing.status) && rank(existing.status) < rank('applied');
      recorded = forward;
      job = {
        ...existing,
        company: existing.company || edit.job.company,
        title: existing.title || edit.job.title,
        location: existing.location || edit.job.location,
        status: forward ? edit.status : existing.status,
        history: forward ? [...existing.history, { status: edit.status, at: now }] : existing.history,
        appliedAt: forward && edit.status === 'applied' ? now : existing.appliedAt,
        updatedAt: now,
      };
    } else {
      recorded = true;
      job = {
        id: id(), ...edit.job, status: edit.status,
        appliedAt: edit.status === 'applied' ? now : undefined,
        createdAt: now, updatedAt: now, notes: '', history: [{ status: edit.status, at: now }],
      };
    }
  } else {
    return { apps };
  }
  return {
    apps: existing ? apps.map((item) => item.id === existing.id ? job : item) : [job, ...apps],
    job,
    change: { kind: 'upsert', job },
    recorded,
  };
}

export type AnswerEdit =
  /** Answers typed into a submitted form: add or update by question, the most recent answer wins. */
  | { kind: 'learn'; found: { question: string; answer: string }[]; company: string }
  /** Set one answer's text, adding it with this question if it isn't saved (any more). */
  | { kind: 'set'; id: string; question: string; answer: string }
  | { kind: 'update'; id: string; patch: Partial<Pick<SavedAnswer, 'question' | 'answer'>> }
  | { kind: 'delete'; id: string };

/**
 * Change one answer, or learn several, without rewriting the others. The background applies it in its write
 * queue, so the side panel, a submitted form and the dashboard can't undo each other's edits. Returns how many
 * answers changed.
 */
export const editAnswer = (edit: AnswerEdit): Promise<number> =>
  browser.runtime.sendMessage({ type: 'edit-answer', edit });

export async function learnAnswers(found: { question: string; answer: string }[], company: string): Promise<number> {
  return found.length ? editAnswer({ kind: 'learn', found, company }) : 0;
}

export function editAnswers(answers: SavedAnswer[], edit: AnswerEdit): { answers: SavedAnswer[]; changed: number } {
  const now = Date.now();
  if (edit.kind === 'delete') {
    const next = answers.filter((a) => a.id !== edit.id);
    return { answers: next, changed: answers.length - next.length };
  }
  if (edit.kind === 'update' || edit.kind === 'set') {
    const existing = answers.find((a) => a.id === edit.id);
    if (!existing) {
      if (edit.kind === 'update') return { answers, changed: 0 };
      return { answers: [{ id: edit.id, question: edit.question, answer: edit.answer, updatedAt: now }, ...answers], changed: 1 };
    }
    const patch = edit.kind === 'set' ? { answer: edit.answer } : edit.patch;
    return { answers: answers.map((a) => (a === existing ? { ...a, ...patch, updatedAt: now } : a)), changed: 1 };
  }
  const next = [...answers];
  let changed = 0;
  for (const f of edit.found) {
    const at = next.findIndex((a) => norm(a.question) === norm(f.question));
    if (at >= 0) {
      if (next[at]!.answer === f.answer) continue;
      next[at] = { ...next[at]!, answer: f.answer, learnedFrom: edit.company, updatedAt: now };
    } else {
      next.push({ id: id(), question: f.question, answer: f.answer, learnedFrom: edit.company, updatedAt: now });
    }
    changed++;
  }
  return { answers: next, changed };
}
