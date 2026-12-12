import { launch, logFailure } from '@/lib/tasks';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import type { SyncStatus } from '@/lib/sync-status';

export function SyncSettings() {
  const [status, setStatus] = useState<SyncStatus>();
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const load = (): Promise<SyncStatus> => browser.runtime.sendMessage({ type: 'sync-status' });
    load().then((initial) => {
      setStatus(initial);
      setUrl(initial.url);
    }).catch(logFailure('reading the sync status'));
    const onChange = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'syncState' in changes) load().then(setStatus).catch(logFailure('reading the sync status'));
    };
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, []);

  async function act(type: 'sync-test' | 'sync-enable' | 'sync-pause') {
    if (type === 'sync-enable' && status?.pending && URL.parse(url.trim())?.origin !== status.url &&
      !confirm('Switch servers? Pending changes will stop going to the old server. Your local jobs will merge with the new server.')) return;
    setMessage('');
    setFailed(false);
    setBusy(true);
    try {
      const result = await browser.runtime.sendMessage({ type, url, token });
      if (!result?.ok) {
        setFailed(true);
        setMessage(result?.error ?? 'Sync settings couldn’t be updated. Try again.');
        return;
      }
      if (type === 'sync-test') setMessage('Connection works.');
      else setToken('');
    } catch {
      setFailed(true);
      setMessage('Sync settings couldn’t be updated. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="setting sync-settings" aria-labelledby="sync-h">
      <form onSubmit={(event) => {
        event.preventDefault();
        launch('turning on sync', () => act('sync-enable'));
      }}>
        <div className="setting-body">
          <h2 id="sync-h">Sync with your Jobfill server</h2>
          <p>Share your job list with your own server. Your profile, files and saved answers stay in this browser.</p>
          <label className="field">
            <span>Server URL</span>
            <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://jobs.example.com" required />
          </label>
          <label className="field">
            <span>Device token</span>
            <input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)}
              placeholder={status?.enabled ? 'Keep current token' : undefined} />
          </label>
          <p className="hint" role="status">
            {status?.enabled
              ? status.lastSync
                ? `Last synced ${new Date(status.lastSync).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`
                : 'Waiting for the first sync.'
              : 'Sync is off.'}
            {!!status?.pending && ` ${status.pending} ${status.pending === 1 ? 'change' : 'changes'} waiting.`}
          </p>
          {status?.error && <p className="form-message" role="alert">{status.error}</p>}
          {message && <p className="form-message" role={failed ? 'alert' : 'status'}>{message}</p>}
        </div>
        <div className="setting-foot">
          {status?.enabled && <button className="btn quiet" type="button" disabled={busy} onClick={() => launch('turning off sync', () => act('sync-pause'))}>Turn off sync</button>}
          <button className="btn" type="button" disabled={busy || !url} onClick={() => launch('testing the connection', () => act('sync-test'))}>Test connection</button>
          <button className="btn primary" type="submit" disabled={busy || !status}>{status?.enabled ? 'Update sync' : 'Turn on sync'}</button>
        </div>
      </form>
    </section>
  );
}
