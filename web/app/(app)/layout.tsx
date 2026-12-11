import { LiveRefresh } from '@/components/live-refresh';
import { Nav } from '@/components/nav';
import { requireOwner } from '@/lib/auth';
import { db } from '@/lib/db';
import { pendingEmails } from '@/lib/emails';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireOwner();
  return (
    <div className="shell">
      <Nav waiting={(await pendingEmails(db)).length} />
      <main className="main">{children}</main>
      <LiveRefresh />
    </div>
  );
}
