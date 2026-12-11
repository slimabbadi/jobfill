import type { Metadata } from 'next';
import { JobForm } from '@/components/job-form';
import { requireOwner } from '@/lib/auth';

export const metadata: Metadata = { title: 'Add job' };

export default async function NewJob() {
  await requireOwner();
  return (
    <div className="narrow">
      <header className="opening"><h1>Add job</h1></header>
      <JobForm />
    </div>
  );
}
