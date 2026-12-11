'use server';

import { headers } from 'next/headers';
import { db } from '@/lib/db';
import { joinWaitlist, signupLimiter, waitlistInput, type WaitlistState } from '@/lib/waitlist';

// Anyone can call this, so it takes no session and reads no owner data.
// Cloudflare sets cf-connecting-ip; behind another proxy the first x-forwarded-for entry is used.
function clientKey(requestHeaders: Headers): string {
  const forwarded = requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (requestHeaders.get('cf-connecting-ip') ?? forwarded ?? 'unknown').slice(0, 64);
}

export async function joinWaitlistAction(_previous: WaitlistState, form: FormData): Promise<WaitlistState> {
  const email = String(form.get('email') ?? '').slice(0, 254);
  const fail = (code: 'email' | 'consent' | 'rate' | 'failed'): WaitlistState => ({ status: 'error', code, email });

  if (!signupLimiter.allow(clientKey(await headers()))) return fail('rate');
  // Bots fill every field. They get the same answer as everyone else and nothing is stored.
  if (String(form.get('website') ?? '') !== '') return { status: 'done' };

  const parsed = waitlistInput.safeParse({
    email,
    locale: form.get('locale'),
    consent: form.get('consent') === 'on',
  });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return fail(field === 'consent' ? 'consent' : field === 'email' ? 'email' : 'failed');
  }
  try {
    await joinWaitlist(db, parsed.data);
  } catch {
    return fail('failed');
  }
  return { status: 'done' };
}
