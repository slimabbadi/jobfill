import type { Metadata } from 'next';
import { ImportBackup } from '@/components/import-backup';
import { disconnectGmailAction, signOutAction, syncGmailAction } from '@/lib/actions';
import { requireOwner } from '@/lib/auth';
import { ago, clockTime } from '@/lib/dates';
import { db } from '@/lib/db';
import { getAccount } from '@/lib/gmail-account';
import { waitingCount } from '@/lib/gmail-sync';

export const metadata: Metadata = { title: 'Settings' };

const RETURNED: Record<string, string> = {
  connected: 'Gmail is connected. Jobfill is reading the last 90 days, a few emails at a time.',
  cancelled: 'Gmail wasn’t connected.',
  'wrong-account': 'Connect the Gmail account you sign in to Jobfill with.',
  failed: 'Google didn’t finish connecting Gmail. Try again.',
};

export default async function Settings({ searchParams }: { searchParams: Promise<{ gmail?: string }> }) {
  await requireOwner();
  const [account, waiting, { gmail }] = await Promise.all([getAccount(db), waitingCount(db), searchParams]);
  const returned = gmail ? RETURNED[gmail] : undefined;
  // The worker renews the watch daily, so an expired one means it isn't running.
  const live = !!account?.watchExpiresAt && account.watchExpiresAt > new Date();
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
        {returned && <p role="status">{returned}</p>}
        {account ? (
          <>
            <p>
              {live
                ? `Watching ${account.email} for job emails. Replies appear on Today as they arrive.`
                : `Reading job emails in ${account.email}. Replies appear on Today after each check.`}{' '}
              {account.lastRunAt
                ? `Last checked ${ago(account.lastRunAt).toLowerCase()} at ${clockTime(account.lastRunAt)}.`
                : 'Waiting for the first check.'}
              {waiting > 0 && ` ${waiting} older ${waiting === 1 ? 'email' : 'emails'} left to read, a few at a time.`}
            </p>
            {!live && (
              <p className="problem">
                New mail isn’t arriving live. Start the worker with <code>pnpm worker</code>.
              </p>
            )}
            {account.problem && <p role="alert" className="problem">{account.problem}</p>}
            <div className="row">
              <form action={syncGmailAction}><button type="submit" className="btn">Check now</button></form>
              <form action={disconnectGmailAction}><button type="submit" className="btn danger">Disconnect</button></form>
            </div>
          </>
        ) : (
          <>
            <p>
              Connect Gmail so replies to your applications show up on Today. Jobfill can only read mail, and keeps job
              emails for 90 days.
            </p>
            <a className="btn primary" href="/api/gmail/connect">Connect Gmail</a>
          </>
        )}
      </section>
      <section>
        <h2>Account</h2>
        <form action={signOutAction}><button type="submit" className="btn">Sign out</button></form>
      </section>
    </div>
  );
}
