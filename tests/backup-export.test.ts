import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { exportBackupFile, exportMessage } from '../src/lib/backup';

const steps = (overrides: Partial<Parameters<typeof exportBackupFile>[0]> = {}) => ({
  build: vi.fn(async () => '{}'),
  download: vi.fn(),
  remember: vi.fn(async () => undefined),
  ...overrides,
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('says nothing after an export that downloaded and recorded the date', async () => {
  const run = steps();
  const outcome = await exportBackupFile(run);
  expect(outcome).toEqual({ downloaded: true, reminderSaved: true });
  expect(run.download).toHaveBeenCalledTimes(1);
  expect(exportMessage(outcome)).toBe('');
});

it('keeps a started download a success when only the reminder write fails', async () => {
  const run = steps({ remember: vi.fn(async () => { throw new Error('storage full'); }) });
  const outcome = await exportBackupFile(run);
  expect(outcome).toEqual({ downloaded: true, reminderSaved: false });
  expect(run.download).toHaveBeenCalledTimes(1);
  const message = exportMessage(outcome);
  expect(message).toContain('Backup downloaded');
  expect(message).not.toContain('Try again');
});

it('reports a failed export when the file never started downloading', async () => {
  const noBuild = steps({ build: vi.fn(async () => { throw new Error('no storage'); }) });
  await expect(exportBackupFile(noBuild)).resolves.toEqual({ downloaded: false });
  expect(noBuild.download).not.toHaveBeenCalled();
  expect(noBuild.remember).not.toHaveBeenCalled();

  const noDownload = steps({ download: vi.fn(() => { throw new Error('blocked'); }) });
  await expect(exportBackupFile(noDownload)).resolves.toEqual({ downloaded: false });
  expect(noDownload.remember).not.toHaveBeenCalled();
  expect(exportMessage({ downloaded: false })).toBe('Couldn’t export the backup. Try again.');
});
