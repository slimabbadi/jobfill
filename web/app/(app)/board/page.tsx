import type { Metadata } from 'next';
import { Board } from '@/components/board';
import { requireOwner } from '@/lib/auth';
import { ago } from '@/lib/dates';
import { db } from '@/lib/db';
import { listJobs } from '@/lib/jobs';

export const metadata: Metadata = { title: 'Jobs' };

export default async function BoardPage() {
  await requireOwner();
  const jobs = (await listJobs(db)).map((j) => ({
    id: j.id,
    company: j.company,
    title: j.title,
    location: j.location,
    status: j.status,
    when: ago(j.appliedAt ?? j.createdAt),
  }));
  return <Board jobs={jobs} />;
}
