import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { Icon, Mark } from '@/ui/icons';
import { useStore } from '@/ui/useStore';
import { useSyncStatus } from '@/ui/useSyncStatus';
import { isStale } from '@/lib/dates';
import { backupFileName, backupJson, downloadText, markBackedUp } from '@/lib/backup';
import { Applications } from './Applications';
import { ProfilePage } from './ProfilePage';
import { AnswersPage } from './AnswersPage';
import { SettingsPage } from './SettingsPage';
import { ToolsPage } from './ToolsPage';

const PAGES = [
  { id: 'applications', label: 'Applications', icon: 'board' },
  { id: 'profile', label: 'Profile', icon: 'user' },
  { id: 'answers', label: 'Saved answers', icon: 'answers' },
  { id: 'tools', label: 'Tools', icon: 'tools' },
  { id: 'settings', label: 'Backup and settings', icon: 'settings' },
] as const;
type PageId = (typeof PAGES)[number]['id'];

function pageFromHash(): PageId {
  const id = location.hash.slice(1);
  return PAGES.some((p) => p.id === id) ? (id as PageId) : 'applications';
}

export async function exportBackup() {
  downloadText(await backupJson(), backupFileName(), 'application/json');
  await markBackedUp();
}

export function App() {
  const data = useStore();
  const sync = useSyncStatus();
  const [page, setPage] = useState<PageId>(pageFromHash);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    void browser.runtime.sendMessage({ type: 'sync-open' });
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = `${PAGES.find((p) => p.id === page)?.label} – Jobfill`;
  }, [page]);

  // Alt+1…5 jumps between sections and leaves focus on the current section's link.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const index = Number(event.key) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= PAGES.length) return;
      if ((event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      location.hash = PAGES[index]!.id;
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.rail a[aria-current="page"]')?.focus());
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  if (!data) return null;

  const counts: Partial<Record<PageId, number>> = {
    applications: data.applications.length,
    answers: data.answers.length,
  };
  const backupDue = data.applications.length > 0 && isStale(data.settings.lastBackupAt);

  return (
    <div className="shell">
      <nav className="rail" aria-label="Sections">
        <div className="wordmark">
          <Mark />
          Jobfill
        </div>
        <ul>
          {PAGES.map((p, index) => (
            <li key={p.id}>
              <a
                href={`#${p.id}`}
                aria-current={page === p.id ? 'page' : undefined}
                title={`Alt+${index + 1}`}
                aria-keyshortcuts={`Alt+${index + 1}`}
              >
                <Icon name={p.icon} />
                <span>{p.label}</span>
                {counts[p.id] ? <span className="count">{counts[p.id]}</span> : null}
              </a>
            </li>
          ))}
        </ul>
        <p className="rail-note small">Works locally with optional job sync. Alt+1–5 switches sections.</p>
      </nav>
      <main className="main">
        {backupDue && page !== 'settings' && (
          <div className="notice" role="status">
            <p>
              {data.settings.lastBackupAt
                ? 'Your last backup is more than a week old.'
                : 'You haven’t backed up yet.'}{' '}
              Uninstalling Jobfill deletes your local data.
            </p>
            <button className="btn" type="button" onClick={exportBackup}>
              Export backup
            </button>
          </div>
        )}
        {page === 'applications' && <Applications data={data} sync={sync} />}
        {page === 'profile' && <ProfilePage data={data} />}
        {page === 'answers' && <AnswersPage answers={data.answers} />}
        {page === 'tools' && <ToolsPage />}
        {page === 'settings' && <SettingsPage data={data} />}
      </main>
    </div>
  );
}
