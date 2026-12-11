import { LiveRefresh } from '@/components/live-refresh';
import { Nav } from '@/components/nav';
import { NoticeProvider } from '@/components/notice';
import { requireOwner } from '@/lib/auth';
import { db } from '@/lib/db';
import { pendingEmails } from '@/lib/emails';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireOwner();
  return (
    <div className="shell">
      <Nav waiting={(await pendingEmails(db)).length} />
      <NoticeProvider>
        <main className="main">{children}</main>
      </NoticeProvider>
      <LiveRefresh />
    </div>
  );
}
