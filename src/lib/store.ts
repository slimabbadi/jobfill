import { browser } from 'wxt/browser';
import type { Application, JobInfo, Profile, Resume, SavedAnswer, Settings, Status } from './types';
import { DEFAULT_SETTINGS, STATUSES } from './types';
import type { SyncMutation } from './sync-protocol';
import { norm } from './text';

/**
 * The local copy stays in this browser even when job sync is enabled.
 * Keys are split so saving a profile doesn't rewrite the (possibly large) resume.
 */
export interface Shape {
  profile: Profile;
  resume: Resume | null;
  /** Anschreiben: German applications often require one as a separate upload */
  coverLetter: Resume | null;
  answers: SavedAnswer[];
  applications: Application[];
  settings: Settings;
}

const DEFAULTS: Shape = {
  profile: {},
  resume: null,
  coverLetter: null,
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
/** Write only the fields given, so edits made elsewhere meanwhile (the side panel, another tab) are kept. */
export const updateProfile = async (fields: Profile) => set('profile', { ...(await getProfile()), ...fields });
export const getResume = () => get('resume');
export const saveResume = (r: Resume | null) => set('resume', r);
export const getCoverLetter = () => get('coverLetter');
export const saveCoverLetter = (r: Resume | null) => set('coverLetter', r);
export const getAnswers = () => get('answers');
export const saveAnswers = (a: SavedAnswer[]) => set('answers', a);
export const getApplications = () => get('applications');
export const getSettings = () => get('settings');
export const saveSettings = (s: Settings) => set('settings', s);

export async function getAll(): Promise<Shape> {
  const [profile, resume, coverLetter, answers, applications, settings] = await Promise.all([
    getProfile(),
    getResume(),
    getCoverLetter(),
    getAnswers(),
    getApplications(),
    getSettings(),
  ]);
  return { profile, resume, coverLetter, answers, applications, settings };
}

export async function replaceAll(data: Shape): Promise<void> {
  await browser.runtime.sendMessage({ type: 'restore-backup', data });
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
  | { kind: 'record'; job: JobInfo; status: Status }
  | { kind: 'add'; job: Application }
  | { kind: 'update'; id: string; patch: Partial<Application> }
  | { kind: 'delete'; id: string };

export const recordJob = (job: JobInfo, status: Status): Promise<Application> =>
  browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'record', job, status } });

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
  };
}

/** Add or update answers by question; the most recent answer to a question wins. */
export async function learnAnswers(found: { question: string; answer: string }[], company: string): Promise<number> {
  if (!found.length) return 0;
  const answers = await getAnswers();
  let changed = 0;
  for (const f of found) {
    const existing = answers.find((a) => norm(a.question) === norm(f.question));
    if (existing) {
      if (existing.answer === f.answer) continue;
      existing.answer = f.answer;
      existing.learnedFrom = company;
      existing.updatedAt = Date.now();
    } else {
      answers.push({ id: id(), question: f.question, answer: f.answer, learnedFrom: company, updatedAt: Date.now() });
    }
    changed++;
  }
  if (changed) await saveAnswers(answers);
  return changed;
}
