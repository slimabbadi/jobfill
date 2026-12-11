'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function Nav({ waiting }: { waiting: number }) {
  const path = usePathname();
  const links = [
    { href: '/', label: 'Today', on: path === '/', count: waiting },
    { href: '/board', label: 'Jobs', on: path.startsWith('/board') || (path.startsWith('/jobs') && path !== '/jobs/new') },
    { href: '/settings', label: 'Settings', on: path === '/settings' },
  ];
  return (
    <header className="bar">
      <Link href="/" className="wordmark">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 4v16M10 4v16M15 4v16M2 17 18 7" />
        </svg>
        Jobfill
      </Link>
      <nav aria-label="Main">
        {links.map((l) => (
          <Link key={l.href} href={l.href} aria-current={l.on ? 'page' : undefined}>
            {l.label}
            {l.count ? <span className="badge" aria-label={`${l.count} to check`}>{l.count}</span> : null}
          </Link>
        ))}
        <Link href="/jobs/new" className="add" aria-current={path === '/jobs/new' ? 'page' : undefined}>
          Add job
        </Link>
      </nav>
    </header>
  );
}
