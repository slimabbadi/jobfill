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

/**
 * A backup as read from a file. The background checks its job list before restoring anything, and lays its
 * settings over the current ones without changing when the last backup was made.
 */
export type Backup = Omit<Shape, 'applications' | 'settings'> & { applications: unknown; settings: unknown };

export async function replaceAll(data: Backup): Promise<void> {
  const result: { ok: boolean; error?: string } | undefined = await browser.runtime.sendMessage({ type: 'restore-backup', data });
  if (!result?.ok) throw new Error(result?.error ?? 'Your backup couldn’t be restored. Try again.');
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
const sent = (s: Status) => s !== 'saved' && s !== 'filled';

/** What an undo asks for: the job and the status being taken back, required so a stale request is refused. */
export interface UndoRequest {
  id: string;
  expected: Status;
}

export type ApplicationEdit =
  | { kind: 'record'; job: JobInfo; status: Status }
  | { kind: 'add'; job: Application }
  | { kind: 'update'; id: string; patch: Partial<Application> }
  | { kind: 'delete'; id: string }
  /** Takes back the job's latest status change: the status and its history entry. */
  | ({ kind: 'undo' } & UndoRequest);

/**
 * What Undo would put back, when the newest history entry is the job's current status and a
 * different status came before it. A second change makes a newer entry, so only the latest change
 * is ever offered; two applications at one company have nothing to swap.
 */
export function undoStatus(app: Application): Status | undefined {
  const latest = app.history.at(-1);
  if (!latest || latest.status !== app.status) return undefined;
  // One undo per change: nothing older is offered once an event has been taken back.
  if (app.undoneAt != null && app.undoneAt >= latest.at) return undefined;
  const previous = app.history.at(-2);
  return previous && previous.status !== latest.status ? previous.status : undefined;
}

/** What may leave the browser: the stored app without either undo marker. */
export function wireApplication(app: Application): Application {
  const { undoneAt: _local, undid: _wire, ...wire } = app;
  return wire;
}

export const recordJob = (job: JobInfo, status: Status): Promise<Application> =>
  browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'record', job, status } });

export const addApplication = (job: Application): Promise<Application> =>
  browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'add', job } });

export async function updateApplication(id: string, patch: Partial<Application>): Promise<void> {
  await browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'update', id, patch } });
}

/** Takes back the latest status change, if it still is the latest one. */
export const undoApplication = (request: UndoRequest): Promise<Application | undefined> =>
  browser.runtime.sendMessage({ type: 'edit-application', edit: { kind: 'undo', ...request } });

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
  if (edit.kind === 'undo') {
    if (!existing || existing.status !== edit.expected) return { apps };
    const back = undoStatus(existing);
    const undone = existing.history.at(-1);
    if (!back || !undone) return { apps };
    const history = existing.history.slice(0, -1);
    const previous = history.at(-1);
    const job: Application = {
      ...existing,
      status: back,
      history,
      // A move back to an unsent status drops the date sent; otherwise the application keeps its day.
      appliedAt: sent(back) ? (existing.appliedAt ?? previous?.at) : undefined,
      updatedAt: now,
      // Remember that this change is spent, without ever sending that memory.
      undoneAt: undone.at,
    };
    return {
      apps: apps.map((item) => item.id === existing.id ? job : item),
      job,
      // The marker names the one event this push takes back; it lives only in the queue item.
      change: { kind: 'upsert', job: { ...wireApplication(job), undid: { status: undone.status, at: undone.at } } },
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
      // A new change is a new undo opportunity.
      job.undoneAt = undefined;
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
