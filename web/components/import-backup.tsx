'use client';

import { launch } from '@shared/tasks';
import { useState } from 'react';
import { importAction } from '@/lib/actions';

const IMPORTABLE: unknown[] = ['jobfill-backup', 'jobfill-jobs'];

export function ImportBackup() {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function read(file: File) {
    setBusy(true);
    setMessage('');
    try {
      const backup = JSON.parse(await file.text());
      if (!IMPORTABLE.includes(backup?.format)) {
        setMessage('This isn’t a Jobfill backup or export. Choose a backup from Downloads, in jobfill-backups, or a jobfill-jobs file.');
      }
      // Only the job list leaves this device; the backup also holds your profile and resume.
      else setMessage(await importAction(backup.applications ?? []));
    } catch {
      setMessage('The file couldn’t be imported. Check your connection, or export a new backup from the extension.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p role="status" className="file-status">{message}</p>
      <label className="btn primary file">
        {busy ? 'Importing…' : 'Choose backup file'}
        <input
          type="file"
          accept="application/json,.json"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) launch('importing the backup', () => read(file));
          }}
        />
      </label>
    </>
  );
}
