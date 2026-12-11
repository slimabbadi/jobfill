import { timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireOwner } from '@/lib/auth';
import { db } from '@/lib/db';
import { STATE_COOKIE, exchangeCode, mailboxAddress, revoke, saveAccount } from '@/lib/gmail-account';
import { CHANNEL, notify } from '@/lib/live';

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Google sends the owner back here after the consent page. */
export async function GET(request: Request) {
  await requireOwner();
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const expected = jar.get(STATE_COOKIE)?.value ?? '';
  jar.delete({ name: STATE_COOKIE, path: '/api/gmail' });
  const code = params.get('code');
  if (!code || !expected || !same(params.get('state') ?? '', expected)) redirect('/settings?gmail=cancelled');

  let problem = '';
  try {
    const { refreshToken, accessToken } = await exchangeCode(code);
    const email = await mailboxAddress(accessToken);
    const owner = process.env.OWNER_EMAIL?.trim().toLowerCase();
    if (owner && email.toLowerCase() !== owner) {
      await revoke(refreshToken);
      problem = 'wrong-account';
    } else {
      await saveAccount(db, email, refreshToken);
    }
  } catch (error) {
    console.error('Connecting Gmail failed', error instanceof Error ? error.message : error);
    problem = 'failed';
  }
  if (problem) redirect(`/settings?gmail=${problem}`);
  // The worker's first check lists the last 12 months and starts watching the inbox.
  await notify(db, CHANNEL.sync);
  redirect('/settings?gmail=connected');
}
