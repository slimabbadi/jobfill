import { beforeEach, expect, it, vi } from 'vitest';

const { storage, background, writes, state } = vi.hoisted(() => ({
  storage: new Map<string, unknown>(),
  // The background's message handlers, set once sync-client has loaded.
  background: {} as Record<string, (message: Record<string, unknown>) => Promise<unknown>>,
  // Every storage write, so a test can see what landed together.
  writes: [] as Record<string, unknown>[],
  // Stand-ins for a full store and a failed cleanup, so both paths can be observed.
  state: { failSet: false, failRemove: false },
}));
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: {
      // A restore must not scan the whole store: it would load every variant file at once.
      get: async (key: string | null) => {
        if (key === null) throw new Error('Reading every key at once is not allowed.');
        return { [key]: structuredClone(storage.get(key)) };
      },
      set: async (items: Record<string, unknown>) => {
        if (state.failSet) throw new Error('Storage is full.');
        writes.push(structuredClone(items));
        for (const [key, value] of Object.entries(items)) storage.set(key, structuredClone(value));
      },
      remove: async (keys: string | string[]) => {
        if (state.failRemove) throw new Error('Storage is busy.');
        for (const key of Array.isArray(keys) ? keys : [keys]) storage.delete(key);
      },
    } },
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => background[String(message.type)]!(structuredClone(message)),
    },
  },
}));
import {
  addApplication, deleteApplication, editAnswer, getAll, getProfile, learnAnswers, recordJob, replaceAll,
  updateProfile, updateSettings,
} from '../src/lib/store';
import type { ApplicationEdit, Backup, Shape } from '../src/lib/store';
import {
  correctVariantLink, editLocalAnswer, editLocalApplication, restoreLocalBackup, updateLocalProfile,
  updateLocalSettings,
} from '../src/lib/sync-client';
import { profileValue } from '../src/lib/fields';
import { backupJson, markBackedUp, restoreJson } from '../src/lib/backup';
import { DEFAULT_SETTINGS } from '../src/lib/types';
import type { AnswerEdit } from '../src/lib/store';
import { dataUrlBytes, lastVariant, MAX_VARIANT_DATA_URL, MAX_VARIANTS } from '../src/lib/variants';
import type { Resume, ResumeVariant, VariantLink } from '../src/lib/types';

background['update-profile'] = (message) => updateLocalProfile(message.fields);
background['restore-backup'] = (message) => restoreLocalBackup(message.data as Backup);
background['edit-application'] = (message) => editLocalApplication(message.edit as ApplicationEdit);
background['link-variant'] = (message) => correctVariantLink(String(message.applicationId), String(message.variantId));
background['edit-answer'] = (message) => editLocalAnswer(message.edit as AnswerEdit);
background['update-settings'] = (message) => updateLocalSettings(message.patch as object);

beforeEach(() => {
  storage.clear();
  writes.length = 0;
  state.failSet = false;
  state.failRemove = false;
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
    variants: [], variantLinks: {}, answers: [], applications: [], settings: DEFAULT_SETTINGS,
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
  await expect(restoreJson(backupFile([job]))).resolves.toEqual({ applications: 1, answers: 0, variants: 0, links: 0 });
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

const jobAt = (company: string) => ({ company, title: 'Developer', location: '', url: '', urlKey: '', source: '' });

const pdfFile = (name = 'cv-en.pdf'): Resume => {
  const dataUrl = `data:application/pdf;base64,${Buffer.from(name).toString('base64')}`;
  return { name, type: 'application/pdf', size: dataUrlBytes(dataUrl) ?? 0, dataUrl };
};

const variantRecord = (over: Partial<ResumeVariant> = {}): ResumeVariant => ({
  id: crypto.randomUUID(), name: 'Backend, English', fileName: 'cv-en.pdf', type: 'application/pdf',
  size: 10, createdAt: 1, updatedAt: 1, ...over,
});

const storedLinks = () => storage.get('variantLinks') as Record<string, VariantLink>;

const backupV2 = (data: Record<string, unknown>) => JSON.stringify({ format: 'jobfill-backup', version: 2, ...data });

/** One variant as a v2 backup nests it: metadata with its file, sizes measured from the file. */
function exportedVariant(over: Record<string, unknown> = {}) {
  const file = pdfFile();
  return {
    id: crypto.randomUUID(), name: 'Backend, English', fileName: 'cv-en.pdf', type: 'application/pdf',
    size: file.size, createdAt: 1, updatedAt: 1, deletedAt: null, file, ...over,
  };
}

it('records the variant the owner picked together with the application', async () => {
  const variant = variantRecord();
  storage.set('variants', [variant]);
  const app = await recordJob(jobAt('Acme'), 'applied', variant.id);
  expect(storedLinks()).toEqual({
    [app.id]: { variantId: variant.id, at: expect.any(Number), source: 'chosen', corrections: [] },
  });
  // One write: the job and its link can't disagree about what was applied.
  expect(writes.some((items) => 'applications' in items && 'variantLinks' in items)).toBe(true);
});

it('writes neither the application nor its link when the job write fails', async () => {
  const variant = variantRecord();
  storage.set('variants', [variant]);
  state.failSet = true;
  await expect(recordJob(jobAt('Acme'), 'applied', variant.id)).rejects.toThrow('Storage is full');
  expect(storage.has('applications')).toBe(false);
  expect(storage.has('variantLinks')).toBe(false);
});

it('defaults an application recorded without a choice to the variant of the most recent link', async () => {
  const chosen = variantRecord({ name: 'Backend' });
  storage.set('variants', [chosen]);
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const first = await recordJob(jobAt('Acme'), 'applied', chosen.id);
  now.mockReturnValue(2000);
  const second = await recordJob(jobAt('Beta'), 'applied');
  expect(storedLinks()[first.id]).toMatchObject({ variantId: chosen.id, source: 'chosen' });
  expect(storedLinks()[second.id]).toEqual({ variantId: chosen.id, at: 2000, source: 'default', corrections: [] });
});

it('replaces an assumed link when the owner picks a variant for the same job later', async () => {
  const assumed = variantRecord({ name: 'Backend' });
  const picked = variantRecord({ name: 'Frontend' });
  storage.set('variants', [assumed, picked]);
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  const saved = await recordJob(jobAt('Acme'), 'saved');
  expect(storedLinks()[saved.id]).toMatchObject({ variantId: assumed.id, source: 'default' });
  vi.mocked(Date.now).mockReturnValue(2000);
  await recordJob(jobAt('Acme'), 'filled', picked.id);
  expect(storedLinks()[saved.id]).toEqual({ variantId: picked.id, at: 2000, source: 'chosen', corrections: [] });
});

it('keeps the chosen link when a later fill of the same job picks nothing', async () => {
  const picked = variantRecord({ name: 'Backend' });
  storage.set('variants', [picked]);
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  const saved = await recordJob(jobAt('Acme'), 'saved', picked.id);
  vi.mocked(Date.now).mockReturnValue(2000);
  await recordJob(jobAt('Acme'), 'filled');
  expect(storedLinks()[saved.id]).toEqual({
    variantId: picked.id, at: 1000, source: 'chosen', corrections: [],
  });
});

it('keeps the link an application was first given when the same job is recorded again', async () => {
  const chosen = variantRecord();
  storage.set('variants', [chosen]);
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  const filled = await recordJob(jobAt('Acme'), 'filled', chosen.id);
  vi.mocked(Date.now).mockReturnValue(2000);
  const applied = await recordJob(jobAt('Acme'), 'applied');
  expect(applied.id).toBe(filled.id);
  expect(applied.status).toBe('applied');
  expect(storedLinks()).toEqual({
    [filled.id]: { variantId: chosen.id, at: 1000, source: 'chosen', corrections: [] },
  });
});

it('records the application without a link when the picked variant is gone', async () => {
  storage.set('variants', [variantRecord()]);
  const app = await recordJob(jobAt('Acme'), 'applied', crypto.randomUUID());
  expect(app.company).toBe('Acme');
  expect(storage.has('variantLinks')).toBe(false);
});

it('leaves jobs that already exist, and jobs added without a fill, unlinked', async () => {
  const variant = variantRecord();
  storage.set('variants', [variant]);
  const past = await addApplication({
    id: crypto.randomUUID(), ...jobAt('Past'), status: 'applied', appliedAt: 1, createdAt: 1, updatedAt: 1,
    notes: '', history: [{ status: 'applied', at: 1 }],
  });
  const recorded = await recordJob(jobAt('Acme'), 'applied');
  expect(Object.keys(storedLinks())).toEqual([recorded.id]);
  expect(storedLinks()[past.id]).toBeUndefined();
});

it('leaves an application that was already sent unlinked when its form is filled again', async () => {
  const variant = variantRecord();
  storage.set('variants', [variant]);
  await addApplication({
    id: crypto.randomUUID(), ...jobAt('Acme'), status: 'applied', appliedAt: 1, createdAt: 1, updatedAt: 1,
    notes: '', history: [{ status: 'applied', at: 1 }],
  });
  await recordJob(jobAt('Acme'), 'filled');
  expect(storage.has('variantLinks')).toBe(false);
});

it('moves a corrected link and keeps its trail without touching the job', async () => {
  const first = variantRecord({ name: 'Backend' });
  const second = variantRecord({ name: 'Frontend' });
  storage.set('variants', [first, second]);
  vi.spyOn(Date, 'now').mockReturnValue(1000);
  const app = await recordJob(jobAt('Acme'), 'applied', first.id);
  const before = structuredClone(storage.get('applications'));

  vi.mocked(Date.now).mockReturnValue(2000);
  await background['link-variant']!({ applicationId: app.id, variantId: second.id });

  expect(storedLinks()[app.id]).toEqual({
    variantId: second.id, at: 1000, source: 'chosen',
    corrections: [{ from: first.id, to: second.id, at: 2000 }],
  });
  // The status timeline and the job's own timestamps are what Analytics counts; a correction isn't a status.
  expect(storage.get('applications')).toEqual(before);
});

it('leaves another application’s link alone when one is corrected', async () => {
  const first = variantRecord({ name: 'Backend' });
  const second = variantRecord({ name: 'Frontend' });
  storage.set('variants', [first, second]);
  const a = await recordJob(jobAt('Acme'), 'applied', first.id);
  const b = await recordJob(jobAt('Beta'), 'applied', second.id);
  const bBefore = structuredClone(storedLinks()[b.id]);

  vi.spyOn(Date, 'now').mockReturnValue(9000);
  await background['link-variant']!({ applicationId: a.id, variantId: second.id });

  expect(storedLinks()[a.id]).toMatchObject({ variantId: second.id });
  expect(storedLinks()[b.id]).toEqual(bBefore);
});

it('appends nothing when a correction repeats the variant already recorded', async () => {
  const variant = variantRecord();
  storage.set('variants', [variant]);
  const app = await recordJob(jobAt('Acme'), 'applied', variant.id);
  await background['link-variant']!({ applicationId: app.id, variantId: variant.id });
  expect(storedLinks()[app.id]).toEqual({
    variantId: variant.id, at: expect.any(Number), source: 'chosen', corrections: [],
  });
});

it('ignores a correction for an application or a variant that isn’t there', async () => {
  const variant = variantRecord();
  storage.set('variants', [variant]);
  const app = await recordJob(jobAt('Acme'), 'applied', variant.id);
  const before = structuredClone(storedLinks());
  writes.length = 0;
  await background['link-variant']!({ applicationId: crypto.randomUUID(), variantId: variant.id });
  await background['link-variant']!({ applicationId: app.id, variantId: crypto.randomUUID() });
  expect(storedLinks()).toEqual(before);
  expect(writes).toHaveLength(0);
});

it('drops an application’s link when the application is deleted', async () => {
  const variant = variantRecord();
  storage.set('variants', [variant]);
  const app = await recordJob(jobAt('Acme'), 'applied', variant.id);
  await deleteApplication(app.id);
  expect(storage.get('variantLinks')).toEqual({});
});

it('round-trips two résumé variants, their files and their links through a backup', async () => {
  const backendFile = pdfFile('cv-en.pdf');
  const frontendFile = pdfFile('lebenslauf.pdf');
  const backend = variantRecord({ name: 'Backend, English', note: 'One page, no photo', size: backendFile.size });
  const frontend = variantRecord({ name: 'Frontend, German', size: frontendFile.size });
  storage.set('variants', [backend, frontend]);
  storage.set(`variant:${backend.id}`, backendFile);
  storage.set(`variant:${frontend.id}`, frontendFile);

  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const first = await recordJob(jobAt('Acme'), 'applied', backend.id);
  now.mockReturnValue(2000);
  const second = await recordJob(jobAt('Beta'), 'applied', frontend.id);
  now.mockReturnValue(3000);
  await background['link-variant']!({ applicationId: second.id, variantId: backend.id });

  const text = await backupJson();
  const exported = JSON.parse(text);
  expect(exported.version).toBe(2);
  expect(exported.variants.map((variant: { id: string }) => variant.id)).toEqual([backend.id, frontend.id]);
  expect(exported.variants[0].deletedAt).toBeNull();
  expect(exported.variants[0].file.dataUrl).toBe(backendFile.dataUrl);
  expect(exported.variantLinks[second.id].corrections).toEqual([
    { from: frontend.id, to: backend.id, at: 3000 },
  ]);

  storage.clear();
  await expect(restoreJson(text)).resolves.toEqual({ applications: 2, answers: 0, variants: 2, links: 2 });
  expect(storage.get('variants')).toEqual([backend, frontend]);
  expect((storage.get(`variant:${backend.id}`) as Resume).dataUrl).toBe(backendFile.dataUrl);
  expect((storage.get(`variant:${frontend.id}`) as Resume).dataUrl).toBe(pdfFile('lebenslauf.pdf').dataUrl);
  expect(storedLinks()[first.id]).toMatchObject({ variantId: backend.id, source: 'chosen', corrections: [] });
  expect(storedLinks()[second.id]).toEqual({
    variantId: backend.id, at: 2000, source: 'chosen',
    corrections: [{ from: frontend.id, to: backend.id, at: 3000 }],
  });

  // The default after a restore is still the variant of the most recent link.
  now.mockReturnValue(4000);
  const third = await recordJob(jobAt('Gamma'), 'applied');
  expect(storedLinks()[third.id]).toEqual({ variantId: backend.id, at: 4000, source: 'default', corrections: [] });
});

it('restores a v1 backup without inventing a variant, and drops bytes it didn’t bring', async () => {
  const orphan = variantRecord();
  storage.set('variants', [orphan]);
  storage.set(`variant:${orphan.id}`, pdfFile());

  const text = backupFile([{ id: 'job-1', ...jobAt('Acme'), status: 'applied', appliedAt: 5, createdAt: 1, updatedAt: 5, notes: '', history: [] }]);
  await expect(restoreJson(text)).resolves.toEqual({ applications: 1, answers: 0, variants: 0, links: 0 });
  expect(storage.get('variants')).toEqual([]);
  expect(storage.get('variantLinks')).toEqual({});
  expect(storage.has(`variant:${orphan.id}`)).toBe(false);

  const unversioned = JSON.stringify({ format: 'jobfill-backup', profile: { firstName: 'Lena' } });
  await expect(restoreJson(unversioned)).resolves.toEqual({ applications: 0, answers: 0, variants: 0, links: 0 });
  expect(storage.get('profile')).toEqual({ firstName: 'Lena' });
});

it('restores a file whose version is there but not a number, without refusing it', async () => {
  // The design reads "1 or absent" as version 1; a legacy exporter writing "1" is the same file.
  const text = JSON.stringify({ format: 'jobfill-backup', version: '1', profile: { firstName: 'Lena' } });
  await expect(restoreJson(text)).resolves.toEqual({ applications: 0, answers: 0, variants: 0, links: 0 });
  expect(storage.get('profile')).toEqual({ firstName: 'Lena' });
});

it('refuses a backup newer than it understands and writes nothing', async () => {
  storage.set('profile', { firstName: 'Old' });
  await expect(restoreJson(backupV2({ version: 3 }))).rejects.toThrow('newer Jobfill');
  expect(storage.get('profile')).toEqual({ firstName: 'Old' });
  expect(storage.has('applications')).toBe(false);
});

it('refuses damaged variant data and writes nothing', async () => {
  storage.set('profile', { firstName: 'Old' });
  const good = exportedVariant();
  const cases: Record<string, unknown>[] = [
    { variants: [{ ...good, id: 'not-a-uuid' }] },
    { variants: [{ ...good, name: 'x'.repeat(61) }] },
    { variants: [{ ...good, note: 'x'.repeat(501) }] },
    // The file's bytes are the truth: three of them, declared as one.
    { variants: [{ ...good, size: 1, file: { ...good.file, size: 1 } }] },
    // The two declarations of size disagree with each other.
    { variants: [{ ...good, size: Number(good.size) + 1 }] },
    { variants: [{ ...good, file: { ...good.file, size: Number(good.size) + 1 } }] },
    { variants: [{ ...good, file: { ...pdfFile(), dataUrl: `data:application/pdf;base64,${'A'.repeat(MAX_VARIANT_DATA_URL)}` } }] },
    { variants: [{ ...good, file: undefined }] },
    { variants: [good, good] },
    { variants: Array.from({ length: MAX_VARIANTS + 1 }, () => exportedVariant()) },
    { variantLinks: { [crypto.randomUUID()]: { variantId: 'v', at: 1, source: 'guessed', corrections: [] } } },
    { variantLinks: { [crypto.randomUUID()]: { variantId: 'v', at: 1, source: 'chosen', corrections: Array.from({ length: 21 }, () => ({ to: 'v', at: 1 })) } } },
  ];
  for (const data of cases) {
    await expect(restoreJson(backupV2(data))).rejects.toThrow(/nothing was changed/i);
    expect(storage.get('profile')).toEqual({ firstName: 'Old' });
    expect(storage.has('applications')).toBe(false);
    expect(storage.has('variants')).toBe(false);
    expect(storage.has('variantLinks')).toBe(false);
  }
});

it('exports a tombstone’s name without its bytes, even when some are still in storage', async () => {
  const deleted = variantRecord({ name: 'Old CV', size: 1000, deletedAt: 5000 });
  storage.set('variants', [deleted]);
  storage.set(`variant:${deleted.id}`, pdfFile());
  const exported = JSON.parse(await backupJson());
  expect(exported.variants).toEqual([{ ...deleted, deletedAt: 5000 }]);
});

it('restores a tombstone as a tombstone: the name survives and the bytes stay gone', async () => {
  const deleted = variantRecord({ name: 'Old CV', deletedAt: 5000 });
  const text = backupV2({
    variants: [{ ...deleted, deletedAt: 5000 }],
    variantLinks: { 'app-1': { variantId: deleted.id, at: 100, source: 'chosen', corrections: [] } },
  });
  await expect(restoreJson(text)).resolves.toEqual({ applications: 0, answers: 0, variants: 1, links: 1 });
  expect(storage.get('variants')).toEqual([{ ...deleted, deletedAt: 5000 }]);
  expect(storage.has(`variant:${deleted.id}`)).toBe(false);
});

it('keeps a link whose variant is missing from the backup', async () => {
  const appId = crypto.randomUUID();
  const text = backupV2({
    variants: [],
    variantLinks: { [appId]: { variantId: 'gone', at: 100, source: 'chosen', corrections: [{ to: 'gone', at: 100 }] } },
  });
  await expect(restoreJson(text)).resolves.toMatchObject({ variants: 0, links: 1 });
  expect(storedLinks()[appId]).toEqual({
    variantId: 'gone', at: 100, source: 'chosen', corrections: [{ to: 'gone', at: 100 }],
  });
  expect(lastVariant([], storedLinks())).toBeUndefined();
});

it('writes a restored backup in one set, jobs, variants, files and links together', async () => {
  const file = pdfFile();
  const variant = exportedVariant({ file });
  const app = {
    id: crypto.randomUUID(), ...jobAt('Acme'), status: 'applied', appliedAt: 5, createdAt: 1, updatedAt: 5,
    notes: '', history: [{ status: 'applied', at: 5 }],
  };
  const link = { variantId: String(variant.id), at: 6, source: 'chosen', corrections: [] };
  await expect(restoreJson(backupV2({ applications: [app], variants: [variant], variantLinks: { [app.id]: link } })))
    .resolves.toEqual({ applications: 1, answers: 0, variants: 1, links: 1 });
  expect(writes).toHaveLength(1);
  expect(Object.keys(writes[0] ?? {}).sort()).toEqual([
    'answers', 'applications', 'coverLetter', 'profile', 'resume', 'settings', 'variants', 'variantLinks',
    `variant:${variant.id}`,
  ].sort());
});

it('does not restore variants or links from a version 1 file', async () => {
  const good = exportedVariant();
  const text = JSON.stringify({
    format: 'jobfill-backup',
    version: 1,
    variants: [good],
    variantLinks: { 'app-1': { variantId: String(good.id), at: 1, source: 'chosen', corrections: [] } },
  });
  await expect(restoreJson(text)).resolves.toEqual({ applications: 0, answers: 0, variants: 0, links: 0 });
  expect(storage.get('variants')).toEqual([]);
  expect(storage.get('variantLinks')).toEqual({});
  expect(storage.has(`variant:${good.id}`)).toBe(false);
});

it('exports a live variant whose bytes are gone as a tombstone, and restores it', async () => {
  const lost = variantRecord({ name: 'Lost CV' });
  storage.set('variants', [lost]);
  const exported = JSON.parse(await backupJson());
  const [variant] = exported.variants as { file?: unknown; deletedAt: number }[];
  if (!variant) throw new Error('Expected the variant in the backup');
  // The alternative is a backup this same version refuses, which is no backup at all.
  expect(variant.file).toBeUndefined();
  expect(typeof variant.deletedAt).toBe('number');

  storage.clear();
  await expect(restoreJson(JSON.stringify(exported))).resolves.toMatchObject({ variants: 1 });
  const [restored] = storage.get('variants') as ResumeVariant[];
  expect(restored).toMatchObject({ id: lost.id, name: 'Lost CV' });
  expect(restored?.deletedAt).toBe(variant.deletedAt);
  expect(storage.has(`variant:${lost.id}`)).toBe(false);
});

it('keeps a restore that succeeded when the replaced files can’t be removed', async () => {
  const old = variantRecord({ name: 'Old CV' });
  storage.set('variants', [old]);
  storage.set(`variant:${old.id}`, pdfFile());
  state.failRemove = true;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const freshFile = pdfFile('new.pdf');
  const fresh = exportedVariant({ name: 'New CV', file: freshFile, size: freshFile.size });
  await expect(restoreJson(backupV2({ variants: [fresh] }))).resolves.toMatchObject({ variants: 1 });
  expect(storage.has(`variant:${fresh.id}`)).toBe(true);
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('résumé variant files'), expect.anything());
});
