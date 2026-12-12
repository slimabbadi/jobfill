import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { getSyncStatus } from '@/lib/sync-status';
import type { SyncStatus } from '@/lib/sync-status';

/** Live sync status, read from storage. Undefined until the first read. */
export function useSyncStatus(): SyncStatus | undefined {
  const [status, setStatus] = useState<SyncStatus>();
  useEffect(() => {
    let alive = true;
    const load = () => {
      getSyncStatus().then((next) => alive && setStatus(next)).catch((error) => console.error('Could not read sync status:', error));
    };
    load();
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && ('syncState' in changes || 'applications' in changes)) load();
    };
    browser.storage.onChanged.addListener(onChange);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChange);
    };
  }, []);
  return status;
}
