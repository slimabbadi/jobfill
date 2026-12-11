import type { Metadata } from 'next';
import { Board } from '@/components/board';
import { requireOwner } from '@/lib/auth';
import { ago } from '@/lib/dates';
import { db } from '@/lib/db';
import { foundApplications } from '@/lib/emails';
import { listJobs } from '@/lib/jobs';

export const metadata: Metadata = { title: 'Jobs' };

export default async function BoardPage() {
  await requireOwner();
  const [list, found] = await Promise.all([listJobs(db), foundApplications(db)]);
  // Rejections seen in the mail for companies not on the board yet.
  const rejections = found
    .filter((a) => a.status === 'rejected')
    .map((a) => ({ key: a.key, ids: a.ids, company: a.company, role: a.role, subject: a.subject, when: ago(a.last) }));
  const jobs = list.map((j) => ({
    id: j.id,
    company: j.company,
    title: j.title,
    location: j.location,
    status: j.status,
    when: ago(j.appliedAt ?? j.createdAt),
  }));
  return <Board jobs={jobs} rejections={rejections} />;
}
