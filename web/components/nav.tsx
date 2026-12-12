'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon, Mark } from '@shared-ui/icons';

export function Nav({ waiting }: { waiting: number }) {
  const path = usePathname();
  const links = [
    { href: '/', label: 'Today', icon: 'today', on: path === '/', count: waiting },
    { href: '/board', label: 'Jobs', icon: 'board', on: path.startsWith('/board') || (path.startsWith('/jobs') && path !== '/jobs/new') },
    { href: '/jobs/new', label: 'Add job', icon: 'plus', on: path === '/jobs/new', phoneOnly: true },
    { href: '/analytics', label: 'Analytics', icon: 'analytics', on: path === '/analytics' },
    { href: '/settings', label: 'Settings', icon: 'settings', on: path === '/settings' },
  ] as const;
  return (
    <header className="sidebar">
      <Link href="/" className="wordmark">
        <Mark />
        Jobfill
      </Link>
      <Link href="/jobs/new" className="btn add-job" aria-current={path === '/jobs/new' ? 'page' : undefined}>
        <Icon name="plus" />
        Add job
      </Link>
      <nav aria-label="Main">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            aria-current={l.on ? 'page' : undefined}
            className={'phoneOnly' in l ? 'phone-only' : undefined}
          >
            <Icon name={l.icon} />
            <span>{l.label}</span>
            {'count' in l && l.count ? <span className="badge" aria-label={`${l.count} to check`}>{l.count}</span> : null}
          </Link>
        ))}
      </nav>
    </header>
  );
}
