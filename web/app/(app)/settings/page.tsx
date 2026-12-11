import type { Metadata } from 'next';
import { ImportBackup } from '@/components/import-backup';
import { signOutAction } from '@/lib/actions';
import { requireOwner } from '@/lib/auth';

export const metadata: Metadata = { title: 'Settings' };

export default async function Settings() {
  await requireOwner();
  return (
    <div className="narrow">
      <header className="opening"><h1>Settings</h1></header>
      <section>
        <h2>Import from the extension</h2>
        <p>
          In the extension, open Backup and settings, then Export backup. Choose that file here. Only your job list is
          uploaded. Your profile and resume stay on your device.
        </p>
        <ImportBackup />
      </section>
      <section>
        <h2>Gmail</h2>
        <p>
          {process.env.INGEST_TOKEN
            ? 'Ready to receive job emails. New replies appear on Today for you to check.'
            : 'Not connected yet.'}
        </p>
      </section>
      <section>
        <h2>Account</h2>
        <form action={signOutAction}><button type="submit" className="btn">Sign out</button></form>
      </section>
    </div>
  );
}
