import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@shared-ui/icons';
import { Trash } from '@/components/trash';
import { requireOwner } from '@/lib/auth';
import { shortDate } from '@/lib/dates';
import { db } from '@/lib/db';
import { listTrash } from '@/lib/jobs';

export const metadata: Metadata = { title: 'Trash' };

export default async function TrashPage() {
  await requireOwner();
  const rows = await listTrash(db);
  return (
    <>
      <div className="topbar">
        <nav aria-label="Breadcrumb" className="crumbs">
          <Link href="/settings">Settings</Link>
          <Icon name="chevron" />
          <h1 className="crumb" aria-current="page">Trash <span className="count">{rows.length}</span></h1>
        </nav>
      </div>
      <div className="content narrow">
        <p className="hint">
          Deleted jobs wait here until you bring them back or delete them for good. They stay off the board,
          Today and Analytics meanwhile.
        </p>
        {rows.length === 0 ? (
          <section className="empty">
            <p>Trash is empty. Jobs you delete from the board or a job page land here.</p>
            <Link href="/board" className="btn">Open the board</Link>
          </section>
        ) : (
          <Trash
            rows={rows.map((row) => ({
              id: row.id,
              name: row.company || row.title || 'Job',
              company: row.company,
              title: row.title,
              status: row.status,
              when: row.deletedAt ? shortDate(row.deletedAt) : '',
            }))}
          />
        )}
      </div>
    </>
  );
}
