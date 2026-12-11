import { betterAuth } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

const WEEK = 7 * 24 * 60 * 60;

// No database: the session lives in an encrypted cookie, since only one person signs in.
export const auth = betterAuth({
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    },
  },
  session: { cookieCache: { enabled: true, maxAge: WEEK, strategy: 'jwe', refreshCache: true } },
  account: { storeStateStrategy: 'cookie' },
  plugins: [nextCookies()],
});

type Viewer = 'owner' | 'stranger' | 'nobody';

export async function viewer(): Promise<Viewer> {
  if (process.env.NODE_ENV === 'development' && process.env.DEV_SKIP_SIGN_IN === '1') return 'owner';
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return 'nobody';
  const owner = process.env.OWNER_EMAIL?.trim().toLowerCase();
  const { email, emailVerified } = session.user;
  return owner && emailVerified && email.toLowerCase() === owner ? 'owner' : 'stranger';
}

/** Call at the top of every page and action that touches data. */
export async function requireOwner(): Promise<void> {
  if ((await viewer()) !== 'owner') redirect('/sign-in');
}
