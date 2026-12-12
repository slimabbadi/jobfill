import { useState } from 'react';
import { exportBackupFile, exportMessage } from '@/lib/backup';
import { launch } from '@/lib/tasks';

/** The Export backup button's action and what to show after it. Each attempt starts with a clean message. */
export function useBackupExport() {
  const [message, setMessage] = useState('');
  const run = () => {
    setMessage('');
    launch('exporting the backup', async () => {
      setMessage(exportMessage(await exportBackupFile()));
    });
  };
  return { message, run };
}
