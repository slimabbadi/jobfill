import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@shared-ui/icons';
import { JobForm } from '@/components/job-form';
import { requireOwner } from '@/lib/auth';
import { db } from '@/lib/db';
import { companyOptions } from '@/lib/jobs';

export const metadata: Metadata = { title: 'Add job' };

export default async function NewJob() {
  await requireOwner();
  const companies = (await companyOptions(db)).map((row) => row.company);
  return (
    <>
      <div className="topbar">
        <nav aria-label="Breadcrumb" className="crumbs">
          <Link href="/board">Jobs</Link>
          <Icon name="chevron" />
          <h1 className="crumb" aria-current="page">Add job</h1>
        </nav>
      </div>
      <div className="content narrow">
        <section className="panel">
          <JobForm companies={companies} />
        </section>
      </div>
    </>
  );
}
