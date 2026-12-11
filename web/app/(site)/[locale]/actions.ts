'use server';

import { headers } from 'next/headers';
import { db } from '@/lib/db';
import { joinWaitlist, signupLimiter, waitlistInput, type WaitlistState } from '@/lib/waitlist';

// Anyone can call this, so it takes no session and reads no owner data.
// Only the header the proxy in front sets can be trusted: Cloudflare overwrites cf-connecting-ip, while a
// proxy such as Caddy appends the caller to x-forwarded-for, so there the last entry is the real one.
function clientKey(requestHeaders: Headers): string {
  const name = (process.env.CLIENT_IP_HEADER || 'cf-connecting-ip').toLowerCase();
  const value = requestHeaders.get(name) ?? '';
  const ip = name === 'x-forwarded-for' ? value.split(',').at(-1) : value;
  return (ip?.trim() || 'unknown').slice(0, 64);
}

export async function joinWaitlistAction(_previous: WaitlistState, form: FormData): Promise<WaitlistState> {
  const email = String(form.get('email') ?? '').slice(0, 254);
  const consent = form.get('consent') === 'on';
  const fail = (code: 'email' | 'consent' | 'rate' | 'failed'): WaitlistState => ({ status: 'error', code, email, consent });

  if (!signupLimiter.allow(clientKey(await headers()))) return fail('rate');
  // Bots fill every field. They get the same answer as everyone else and nothing is stored.
  if (String(form.get('website') ?? '') !== '') return { status: 'done' };

  const parsed = waitlistInput.safeParse({
    email,
    locale: form.get('locale'),
    consent,
  });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return fail(field === 'consent' ? 'consent' : field === 'email' ? 'email' : 'failed');
  }
  try {
    await joinWaitlist(db, parsed.data);
  } catch (error) {
    console.error('Waitlist sign-up failed', error);
    return fail('failed');
  }
  return { status: 'done' };
}
