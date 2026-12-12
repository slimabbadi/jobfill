import { useState } from 'react';
import { browser } from 'wxt/browser';
import type { Resume, Settings } from '@/lib/types';
import { updateSettings } from '@/lib/store';
import { applicationsCsv, downloadText, restoreJson } from '@/lib/backup';
import { documentFileName, downloadStoredDocuments, storedDocuments } from '@/lib/csv';
import type { StoreData } from '@/ui/useStore';
import { exportBackup } from './App';
import { SyncSettings } from './SyncSettings';

export function SettingsPage({ data }: { data: StoreData }) {
  const { settings } = data;
  const [message, setMessage] = useState('');
  const [documentMessage, setDocumentMessage] = useState('');
  const set = (patch: Partial<Settings>) => updateSettings(patch);
  const documents = storedDocuments(data);

  async function restore(file: File | undefined) {
    setMessage('');
    if (!file) return;
    if (!confirm('Restore your profile and saved answers from this file? If you’ve set up sync, backup jobs merge with your list. Otherwise they replace it.')) return;
    try {
      const result = await restoreJson(await file.text());
      setMessage(`Restored ${result.applications} applications and ${result.answers} saved answers.`);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }

  async function saveDocument(file: Resume): Promise<void> {
    const filename = documentFileName(file.name);
    try {
      await browser.downloads.download({ url: file.dataUrl, filename });
    } catch {
      // Firefox can refuse data: URLs in the downloads API; an anchor saves the same local file.
      const link = document.createElement('a');
      link.href = file.dataUrl;
      link.download = filename;
      link.click();
    }
  }

  async function download(file: Resume, label: string) {
    setDocumentMessage('');
    const started = await downloadStoredDocuments([{ label, file }], saveDocument);
    setDocumentMessage(started
      ? `Downloading ${label.toLowerCase()}: ${file.name}.`
      : `Couldn’t download ${file.name}. Try again from this page.`);
  }

  async function downloadAll() {
    setDocumentMessage('');
    const started = await downloadStoredDocuments(documents, saveDocument);
    setDocumentMessage(started === documents.length
      ? `Started ${started} ${started === 1 ? 'download' : 'downloads'}.`
      : `Started ${started} of ${documents.length} downloads. Check your Downloads folder.`);
  }

  const last = settings.lastBackupAt ? new Date(settings.lastBackupAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Backup and settings</h1>
        </div>
      </header>

      <SyncSettings />

      <section className="panel">
        <h2>Backup</h2>
        <p className="muted">
          Uninstalling the extension or clearing browser data deletes your local data. Keep a backup file somewhere safe.
        </p>
        <p className="small">{last ? `Last backup: ${last}` : 'No backup yet.'}</p>
        <div className="actions">
          <button className="btn primary" type="button" onClick={exportBackup}>
            Export backup
          </button>
          <label className="btn">
            Restore from backup
            <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => void restore(e.target.files?.[0])} />
          </label>
          <button
            className="btn"
            type="button"
            onClick={() => {
              downloadText(applicationsCsv(data.applications), 'jobfill-applications.csv', 'text/csv');
              setMessage(`Exported all ${data.applications.length} applications to a CSV file.`);
            }}
            disabled={!data.applications.length}
          >
            Export all applications (CSV)
          </button>
        </div>
        <p className="hint">
          Columns: company, role, location, status, applied date, added date, source, posting URL and notes. Fields with
          commas or quotes are quoted so spreadsheets read them correctly.
        </p>
        {message && (
          <p className="form-message" role="status">
            {message}
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={settings.autoBackup} onChange={(e) => void set({ autoBackup: e.target.checked })} />
          <span>
            Save a backup every week automatically
            <br />
            <span className="muted small">Goes to your Downloads folder, under jobfill-backups.</span>
          </span>
        </label>
      </section>

      <section className="panel">
        <h2>Documents</h2>
        <p className="muted">The files saved with your profile. They stay in this browser; downloading copies them to your Downloads folder.</p>
        {documents.length === 0 ? (
          <p className="hint">
            No files saved yet. Add a resume or cover letter on the <a href="#profile">Profile page</a>.
          </p>
        ) : (
          documents.map(({ label, file }) => (
            <div className="resume" key={label}>
              <p>
                <span className="doc-label">{label}</span>
                <strong>{file.name}</strong> <span className="muted">({Math.max(1, Math.round(file.size / 1024))} KB)</span>
              </p>
              <button className="btn" type="button" onClick={() => void download(file, label)}>
                Download
              </button>
            </div>
          ))
        )}
        {documents.length > 1 && (
          <div className="actions">
            <button className="btn" type="button" onClick={() => void downloadAll()}>
              Download all ({documents.length})
            </button>
          </div>
        )}
        {documentMessage && (
          <p className="form-message" role="status">
            {documentMessage}
          </p>
        )}
      </section>

      <section className="panel">
        <h2>Filling forms</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.showFloatingButton}
            onChange={(e) => void set({ showFloatingButton: e.target.checked })}
          />
          <span>
            Show the Fill application button on application forms
            <br />
            <span className="muted small">You can always fill from the toolbar icon or with the keyboard shortcut.</span>
          </span>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.overwriteFilled}
            onChange={(e) => void set({ overwriteFilled: e.target.checked })}
          />
          <span>
            Replace answers already in a form
            <br />
            <span className="muted small">Off by default, so whatever a site pre-filled from your account stays.</span>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.learnAnswers} onChange={(e) => void set({ learnAnswers: e.target.checked })} />
          <span>
            Save new answers when I submit an application
            <br />
            <span className="muted small">Passwords and ID numbers are never saved.</span>
          </span>
        </label>
        <div className="row narrow">
          <label className="field">
            <span>Daily goal</span>
            <input
              type="number"
              min={0}
              max={200}
              value={settings.dailyGoal}
              onChange={(e) => void set({ dailyGoal: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.dailyGoalPrompt}
            onChange={(e) => void set({ dailyGoalPrompt: e.target.checked })}
          />
          <span>
            Show today’s goal once a day
            <br />
            <span className="muted small">Appears in the toolbar popup once per local day. Turn it off here any time.</span>
          </span>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.reportUnsupportedForms}
            onChange={(e) => void set({ reportUnsupportedForms: e.target.checked })}
          />
          <span>
            Offer to report forms Jobfill can’t fill
            <br />
            <span className="muted small">
              Off by default. A report includes the site’s domain, page language and field counts, never what you type.
              You see the whole payload before anything is sent.
            </span>
          </span>
        </label>
        <p className="small">
          Keyboard shortcuts: <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> fills a form, <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>{' '}
          opens this dashboard, and <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd>–<kbd>5</kbd> switch sections.{' '}
          <button
            className="btn quiet"
            type="button"
            onClick={() => void browser.tabs.create({ url: 'chrome://extensions/shortcuts' })}
          >
            Change shortcut
          </button>
        </p>
      </section>
    </>
  );
}
