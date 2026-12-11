import type { Metadata } from 'next';
import { Board } from '@/components/board';
import { requireOwner } from '@/lib/auth';
import { ago, timeZone } from '@/lib/dates';
import { db } from '@/lib/db';
import { foundApplications } from '@/lib/emails';
import { jobCard, listJobCards } from '@/lib/jobs';

export const metadata: Metadata = { title: 'Jobs' };

export default async function BoardPage() {
  await requireOwner();
  const [list, found] = await Promise.all([listJobCards(db), foundApplications(db)]);
  // Rejections seen in the mail for companies not on the board yet.
  const rejections = found
    .filter((a) => a.status === 'rejected')
    .map((a) => ({
      key: a.key, ids: a.ids, company: a.company, role: a.role, title: a.role, subject: a.subject, text: a.subjects,
      status: a.status, source: 'Email', receivedAt: a.last.getTime(), updatedAt: a.last.getTime(),
      hasReplies: true, disputed: a.disputed, when: ago(a.last),
    }));
  const jobs = list.map((j) => ({ ...jobCard(j), when: ago(j.appliedAt ?? j.createdAt) }));
  return <Board jobs={jobs} rejections={rejections} timeZone={timeZone} />;
}
