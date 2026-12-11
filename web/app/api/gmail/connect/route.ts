import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireOwner } from '@/lib/auth';
import { STATE_COOKIE, consentUrl } from '@/lib/gmail-account';

/** Sends the owner to Google's consent page for read-only Gmail access. */
export async function GET() {
  await requireOwner();
  const state = randomBytes(24).toString('base64url');
  (await cookies()).set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/gmail',
    maxAge: 600,
  });
  redirect(consentUrl(state));
}
