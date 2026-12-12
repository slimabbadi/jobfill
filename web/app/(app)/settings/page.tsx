import type { Metadata } from 'next';
import Link from 'next/link';
import { CreateDeviceToken } from '@/components/create-device-token';
import { ImportBackup } from '@/components/import-backup';
import { chooseJudgeAction, disconnectGmailAction, restoreIgnoredFoundAction, revokeDeviceTokenAction, signOutAction, syncGmailAction } from '@/lib/actions';
import { requireOwner } from '@/lib/auth';
import { agoInline, clockTime, shortDate } from '@/lib/dates';
import { db } from '@/lib/db';
import { listDeviceTokens } from '@/lib/device-tokens';
import { ignoredApplications } from '@/lib/emails';
import { getAccount } from '@/lib/gmail-account';
import { waitingCount } from '@/lib/gmail-sync';
import { trashCount } from '@/lib/jobs';
import { availableJudges, chosenJudge } from '@/lib/judge';

export const metadata: Metadata = { title: 'Settings' };

const RETURNED: Record<string, string> = {
  connected: 'Gmail is connected. Jobfill is reading the last 12 months, a few emails at a time.',
  cancelled: 'Gmail wasn’t connected.',
  'wrong-account': 'Connect the Gmail account you sign in to Jobfill with.',
  failed: 'Google didn’t finish connecting Gmail. Try again.',
};

export default async function Settings({ searchParams }: { searchParams: Promise<{ gmail?: string }> }) {
  await requireOwner();
  const [account, waiting, chosen, devices, trashed, ignored, { gmail }] = await Promise.all([
    getAccount(db),
    waitingCount(db),
    chosenJudge(db),
    listDeviceTokens(db),
    trashCount(db),
    ignoredApplications(db),
    searchParams,
  ]);
  const judges = availableJudges().map(({ name, label }) => ({ name, label }));
  const returned = gmail ? RETURNED[gmail] : undefined;
  // The worker renews the watch daily, so an expired one means it isn't running.
  const live = !!account?.watchExpiresAt && account.watchExpiresAt > new Date();
  return (
    <>
      <div className="topbar">
        <h1 className="crumb">Settings</h1>
      </div>
      <div className="content narrow">
        <section className="setting" aria-labelledby="devices-h">
          <div className="setting-body">
            <h2 id="devices-h">Browser extension</h2>
            <p>Create a token for each browser you want to sync. Paste the token and this site’s URL into the extension’s settings.</p>
            {devices.map((device) => (
              <div className="row device" key={device.id}>
                <div>
                  <strong>{device.name}</strong>
                  <p className="hint">
                    Created {shortDate(device.createdAt)}. {device.lastUsedAt ? `Last used ${shortDate(device.lastUsedAt)}.` : 'Never used.'}
                  </p>
                </div>
                <form action={revokeDeviceTokenAction}>
                  <input type="hidden" name="id" value={device.id} />
                  <button type="submit" className="btn danger" aria-label={`Revoke token for ${device.name}`}>Revoke</button>
                </form>
              </div>
            ))}
          </div>
          <CreateDeviceToken />
        </section>
        <section className="setting" aria-labelledby="export-h">
          <div className="setting-body">
            <h2 id="export-h">Export your jobs</h2>
            <p>
              Download every job on your board with its notes. The JSON file also keeps each job’s status history,
              posting text, contacts and schedule, and you can import it here again, for example on a new server.
              The spreadsheet has one row per job.
            </p>
            <p className="hint">
              Emails, Gmail details, device tokens, settings and deleted jobs aren’t included. Your profile and resume
              stay in the extension’s own backup.
            </p>
          </div>
          <div className="setting-foot">
            <a className="btn" href="/api/export?format=json">Download JSON</a>
            <a className="btn" href="/api/export?format=csv">Download spreadsheet (CSV)</a>
          </div>
        </section>
        <section className="setting" aria-labelledby="import-h">
          <div className="setting-body">
            <h2 id="import-h">Import jobs</h2>
            <p>
              In the extension, open Backup and settings, then Export backup. Choose that file here, or a JSON file from
              Export your jobs. Only your job list is uploaded. Your profile and resume stay on your device.
            </p>
          </div>
          <div className="setting-foot">
            <ImportBackup />
          </div>
        </section>
        <section className="setting" aria-labelledby="trash-h">
          <div className="setting-body">
            <h2 id="trash-h">Trash</h2>
            <p>
              A job you delete moves here instead of disappearing. It stays off the board and Today until you
              bring it back, or delete it for good.
            </p>
          </div>
          <div className="setting-foot">
            <Link className="btn" href="/trash">Open Trash{trashed ? ` (${trashed})` : ''}</Link>
          </div>
        </section>
        <section className="setting" aria-labelledby="gmail-h">
          <div className="setting-body">
            <h2 id="gmail-h">Gmail</h2>
            {returned && <p role="status">{returned}</p>}
            {account ? (
              <>
                <p className={`status ${live ? 's-offer' : 's-withdrawn'}`}>
                  {live ? `Watching ${account.email}` : `Connected to ${account.email}, not watching`}
                </p>
                <p>
                  {live
                    ? 'Replies appear on Today as they arrive.'
                    : 'New mail isn’t arriving live. Start the worker with pnpm worker.'}{' '}
                  {account.lastRunAt
                    ? `Last checked ${agoInline(account.lastRunAt)} at ${clockTime(account.lastRunAt)}.`
                    : 'Waiting for the first check.'}
                  {waiting > 0 && ` ${waiting} older ${waiting === 1 ? 'email' : 'emails'} left to read, a few at a time.`}
                </p>
                {account.problem && <p role="alert" className="problem">{account.problem}</p>}
              </>
            ) : (
              <p>
                Connect Gmail so replies to your applications show up on Today. Jobfill can only read mail, and keeps job
                emails for 12 months.
              </p>
            )}
          </div>
          <div className="setting-foot">
            {account ? (
              <>
                <form action={disconnectGmailAction}><button type="submit" className="btn danger">Disconnect</button></form>
                <form action={syncGmailAction}><button type="submit" className="btn">Check now</button></form>
              </>
            ) : (
              <a className="btn primary" href="/api/gmail/connect">Connect Gmail</a>
            )}
          </div>
        </section>
        {ignored.length > 0 && (
          <section className="setting" aria-labelledby="ignored-h">
            <div className="setting-body">
              <h2 id="ignored-h">Ignored mail</h2>
              <p>
                Applications you set aside from Found in your email. Restoring one puts it back for review, or
                files it under the job you already track, so nothing is added twice.
              </p>
              {ignored.map((app) => (
                <div className="row device" key={app.key}>
                  <div>
                    <strong>{app.company}</strong>
                    <p className="hint">
                      {app.role || app.subject || 'No role recorded'} · last email {shortDate(app.last)}
                    </p>
                  </div>
                  <form action={restoreIgnoredFoundAction}>
                    {app.ids.map((id) => <input key={id} type="hidden" name="id" value={id} />)}
                    <button type="submit" className="btn" aria-label={`Restore ${app.company}`}>Restore</button>
                  </form>
                </div>
              ))}
            </div>
          </section>
        )}
        <section className="setting" aria-labelledby="judge-h">
          <form action={chooseJudgeAction}>
            <div className="setting-body">
              <h2 id="judge-h">Sorting replies</h2>
              <p>
                A model reads each email that names a company on your list and decides what it is. Its text is sent to
                the model’s provider. Word matching checks every answer, and flags the reply when it reads it
                differently. If the model can’t be reached, word matching decides.
              </p>
              <label className="field">
                <span>Sort with</span>
                <select name="judge" defaultValue={judges.some((j) => j.name === chosen) ? chosen : 'words'}>
                  {judges.map((j) => <option key={j.name} value={j.name}>{j.label}</option>)}
                </select>
              </label>
              {judges.length === 1 && (
                <p className="hint">To use Jev, add TYPESAFE_API_KEY to web/.env.local and restart.</p>
              )}
            </div>
            <div className="setting-foot">
              <button type="submit" className="btn">Save</button>
            </div>
          </form>
        </section>
        <section className="setting" aria-labelledby="account-h">
          <div className="setting-body">
            <h2 id="account-h">Account</h2>
          </div>
          <div className="setting-foot">
            <form action={signOutAction}><button type="submit" className="btn">Sign out</button></form>
          </div>
        </section>
      </div>
    </>
  );
}
