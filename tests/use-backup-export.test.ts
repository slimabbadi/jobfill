import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useBackupExport } from '../src/entrypoints/dashboard/useBackupExport';

const exportBackupFileMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/backup', async (original) => ({ ...(await original<typeof import('../src/lib/backup')>()), exportBackupFile: exportBackupFileMock }));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  exportBackupFileMock.mockReset();
  document.body.replaceChildren();
});

it('clears the message when an export attempt starts and after a successful retry', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  function Probe() {
    const backup = useBackupExport();
    return createElement('div', null,
      createElement('button', { onClick: backup.run }, 'Export'),
      createElement('p', { id: 'message' }, backup.message));
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(createElement(Probe)));
  const message = () => host.querySelector('#message')!.textContent;
  const click = () => act(async () => { host.querySelector('button')!.click(); });

  exportBackupFileMock.mockResolvedValueOnce({ downloaded: false });
  await click();
  expect(message()).toBe('Couldn’t export the backup. Try again.');

  // The retry is slow: the old error must already be gone while it runs.
  let finish!: (outcome: { downloaded: true; reminderSaved: boolean }) => void;
  exportBackupFileMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await click();
  expect(message()).toBe('');
  await act(async () => finish({ downloaded: true, reminderSaved: true }));
  expect(message()).toBe('');

  // The reminder write failing is reported as such, not as a failed export.
  exportBackupFileMock.mockResolvedValueOnce({ downloaded: true, reminderSaved: false });
  await click();
  expect(message()).toContain('Backup downloaded');
  expect(message()).not.toContain('Try again');
  expect(exportBackupFileMock).toHaveBeenCalledTimes(3);
  await act(async () => root.unmount());
});
