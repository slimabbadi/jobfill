import { beforeEach, expect, it, vi } from 'vitest';

const { storage, background } = vi.hoisted(() => ({
  storage: new Map<string, unknown>(),
  // The background's message handlers, set once sync-client has loaded.
  background: {} as Record<string, (message: Record<string, unknown>) => Promise<unknown>>,
}));
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: {
      get: async (key: string) => ({ [key]: structuredClone(storage.get(key)) }),
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) storage.set(key, structuredClone(value));
      },
    } },
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => background[String(message.type)]!(structuredClone(message)),
    },
  },
}));
import { editAnswer, getAll, getProfile, learnAnswers, replaceAll, updateProfile, updateSettings } from '../src/lib/store';
import type { ApplicationEdit, Shape } from '../src/lib/store';
import { editLocalAnswer, editLocalApplication, restoreLocalBackup, updateLocalProfile, updateLocalSettings } from '../src/lib/sync-client';
import { profileValue } from '../src/lib/fields';
import { markBackedUp, restoreJson } from '../src/lib/backup';
import { DEFAULT_SETTINGS } from '../src/lib/types';
import type { AnswerEdit } from '../src/lib/store';
import type { Application } from '../src/lib/types';

background['update-profile'] = (message) => updateLocalProfile(message.fields);
background['restore-backup'] = (message) => restoreLocalBackup(message.data as Shape);
background['edit-answer'] = (message) => editLocalAnswer(message.edit as AnswerEdit);
background['edit-application'] = (message) => editLocalApplication(message.edit as ApplicationEdit);
background['update-settings'] = (message) => updateLocalSettings(message.patch as object);

beforeEach(() => {
  storage.clear();
  vi.restoreAllMocks();
});

it('reads a restored profile with numbers and nulls as text the filler can use', async () => {
  storage.set('profile', { phone: 4915112345678, city: null, firstName: ' Lena ', salary: Number.NaN, consent: true });
  const { profile } = await getAll();
  expect(profile).toEqual({ phone: '4915112345678', firstName: ' Lena ' });
  expect(profileValue(profile, 'phone')).toBe('4915112345678');
  expect(profileValue(profile, 'location')).toBe('');
});

it('reads a damaged profile that is not an object as empty', async () => {
  storage.set('profile', ['Lena']);
  expect(await getProfile()).toEqual({});
});

it('saves only the fields given and keeps the rest of the stored profile', async () => {
  storage.set('profile', { firstName: 'Lena', city: 'Berlin' });
  await updateProfile({ firstName: 'Alex' });
  expect(storage.get('profile')).toEqual({ firstName: 'Alex', city: 'Berlin' });
});

it('keeps both fields when the dashboard and the side panel save the profile at the same moment', async () => {
  storage.set('profile', { firstName: 'Lena' });
  await Promise.all([updateProfile({ city: 'Berlin' }), updateProfile({ phone: '+49 151 1234' })]);
  expect(storage.get('profile')).toEqual({ firstName: 'Lena', city: 'Berlin', phone: '+49 151 1234' });
});

it('applies a profile edit made during a backup restore on top of the restored profile', async () => {
  storage.set('profile', { firstName: 'Old', city: 'Hamburg' });
  const backup: Shape = {
    profile: { firstName: 'Lena', lastName: 'Kraus' }, resume: null, coverLetter: null,
    answers: [], applications: [], settings: DEFAULT_SETTINGS,
  };
  await Promise.all([replaceAll(backup), updateProfile({ city: 'Berlin' })]);
  expect(storage.get('profile')).toEqual({ firstName: 'Lena', lastName: 'Kraus', city: 'Berlin' });
});

it('stores only text from a profile edit message', async () => {
  storage.set('profile', { firstName: 'Lena' });
  await updateLocalProfile({ city: 'Berlin', firstName: null, phone: 4915112345678, tags: ['x'] });
  expect(storage.get('profile')).toEqual({ firstName: 'Lena', city: 'Berlin', phone: '4915112345678' });
});

const backupFile = (applications: unknown) =>
  JSON.stringify({ format: 'jobfill-backup', version: 1, profile: { firstName: 'Lena' }, applications });

it('refuses a backup with a damaged job list and changes nothing', async () => {
  storage.set('profile', { firstName: 'Old' });
  await expect(restoreJson(backupFile([{ id: 'job-1', company: 'Acme' }]))).rejects.toThrow('damaged');
  expect(storage.get('profile')).toEqual({ firstName: 'Old' });
  expect(storage.has('applications')).toBe(false);
});

it('restores a backup’s jobs and profile', async () => {
  const job = {
    id: 'job-1', company: 'Acme', title: 'Developer', location: '', url: '', urlKey: '', source: '',
    status: 'applied', appliedAt: 5, createdAt: 1, updatedAt: 5, notes: '', history: [{ status: 'applied', at: 5 }],
  };
  await expect(restoreJson(backupFile([job]))).resolves.toEqual({ applications: 1, answers: 0 });
  expect(storage.get('applications')).toEqual([job]);
  expect(storage.get('profile')).toEqual({ firstName: 'Lena' });
});

const saved = (id: string, question: string, answer: string) => ({ id, question, answer, updatedAt: 1 });
const storedAnswers = () => (storage.get('answers') as { question: string; answer: string }[])
  .map(({ question, answer }) => ({ question, answer }));

it('keeps an answer learned from a submitted form while the dashboard edits and the side panel saves others', async () => {
  storage.set('answers', [saved('a', 'Notice period', '1 month'), saved('b', 'Salary', '60k')]);
  await Promise.all([
    learnAnswers([{ question: 'How did you hear about us?', answer: 'XING' }], 'Acme'),
    editAnswer({ kind: 'update', id: 'a', patch: { answer: '3 months' } }),
    editAnswer({ kind: 'set', id: 'b', question: 'Salary', answer: '65k' }),
  ]);
  expect(storedAnswers()).toEqual(expect.arrayContaining([
    { question: 'Notice period', answer: '3 months' },
    { question: 'Salary', answer: '65k' },
    { question: 'How did you hear about us?', answer: 'XING' },
  ]));
  expect(storedAnswers()).toHaveLength(3);
});

it('doesn’t bring back an answer deleted in the dashboard when another page edits it', async () => {
  storage.set('answers', [saved('a', 'Notice period', '1 month'), saved('b', 'Salary', '60k')]);
  await Promise.all([
    editAnswer({ kind: 'delete', id: 'a' }),
    editAnswer({ kind: 'update', id: 'a', patch: { question: 'Notice' } }),
  ]);
  expect(storedAnswers()).toEqual([{ question: 'Salary', answer: '60k' }]);
});

it('applies an answer saved in the side panel during a backup restore on top of the restored answers', async () => {
  storage.set('answers', [saved('old', 'Old question', 'old')]);
  const backup = JSON.stringify({ format: 'jobfill-backup', version: 1, answers: [saved('r', 'Notice period', '1 month')] });
  await Promise.all([restoreJson(backup), editAnswer({ kind: 'set', id: 'new', question: 'Salary', answer: '60k' })]);
  expect(storedAnswers()).toEqual([{ question: 'Salary', answer: '60k' }, { question: 'Notice period', answer: '1 month' }]);
});

it('keeps both a finished backup and a switch saved on the Settings page at the same moment', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(5000);
  storage.set('settings', { ...DEFAULT_SETTINGS, lastBackupAt: 1000 });
  await Promise.all([markBackedUp(), updateSettings({ autoBackup: false }), updateSettings({ dailyGoal: 9 })]);
  expect(storage.get('settings')).toEqual({ ...DEFAULT_SETTINGS, autoBackup: false, dailyGoal: 9, lastBackupAt: 5000 });
});

it('restores a backup’s settings but keeps when this browser last saved a backup, even one made during the restore', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(5000);
  storage.set('settings', { ...DEFAULT_SETTINGS, lastBackupAt: 1000 });
  const backup = JSON.stringify({ format: 'jobfill-backup', version: 1, settings: { dailyGoal: 9, lastBackupAt: 1 } });
  await Promise.all([restoreJson(backup), markBackedUp()]);
  expect(storage.get('settings')).toEqual({ ...DEFAULT_SETTINGS, dailyGoal: 9, lastBackupAt: 5000 });

  vi.mocked(Date.now).mockReturnValue(6000);
  await Promise.all([markBackedUp(), restoreJson(backup)]);
  expect(storage.get('settings')).toEqual({ ...DEFAULT_SETTINGS, dailyGoal: 9, lastBackupAt: 6000 });
});

const localJob = { company: 'Acme', title: 'Developer', location: '', url: '', urlKey: '', source: '' };
const storedApplications = () => storage.get('applications') as Application[];

it('takes back the latest status change in the local job store, without sync', async () => {
  const saved = await editLocalApplication({ kind: 'record', job: localJob, status: 'applied' });
  if (!saved) throw new Error('Expected the job to be saved');
  await editLocalApplication({ kind: 'update', id: saved.id, patch: { status: 'interviewing' } });

  const undone = await editLocalApplication({ kind: 'undo', id: saved.id, expected: 'interviewing' });
  expect(undone).toMatchObject({ status: 'applied', history: [{ status: 'applied', at: expect.any(Number) }] });
  expect(storedApplications()).toEqual([undone]);
  // Local storage only: no sync state was ever set up.
  expect(storage.has('syncState')).toBe(false);

  // The only status change left is the application itself; nothing is left to take back.
  expect(await editLocalApplication({ kind: 'undo', id: saved.id, expected: 'applied' })).toBeUndefined();
});

it('takes back only the newest change, and clears the date sent when it goes back to unsent', async () => {
  const saved = await editLocalApplication({ kind: 'record', job: localJob, status: 'saved' });
  if (!saved) throw new Error('Expected the job to be saved');
  await editLocalApplication({ kind: 'update', id: saved.id, patch: { status: 'applied' } });
  await editLocalApplication({ kind: 'update', id: saved.id, patch: { status: 'interviewing' } });

  const back = await editLocalApplication({ kind: 'undo', id: saved.id, expected: 'interviewing' });
  expect(back).toMatchObject({ status: 'applied', appliedAt: expect.any(Number) });
  expect(storedApplications()[0]?.history.map((entry) => entry.status)).toEqual(['saved', 'applied']);
  // One undo per change: pressing it again does not rewind the application too.
  expect(await editLocalApplication({ kind: 'undo', id: saved.id, expected: 'applied' })).toBeUndefined();
  expect(storedApplications()[0]).toMatchObject({ status: 'applied' });
});

it('refuses an undo whose expected change is no longer the latest', async () => {
  const saved = await editLocalApplication({ kind: 'record', job: localJob, status: 'applied' });
  if (!saved) throw new Error('Expected the job to be saved');
  await editLocalApplication({ kind: 'update', id: saved.id, patch: { status: 'interviewing' } });
  await editLocalApplication({ kind: 'update', id: saved.id, patch: { status: 'offer' } });

  // A toast from the older change must not take back the newer one.
  expect(await editLocalApplication({ kind: 'undo', id: saved.id, expected: 'interviewing' })).toBeUndefined();
  expect(storedApplications()[0]).toMatchObject({ status: 'offer' });
});
