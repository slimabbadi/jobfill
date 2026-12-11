import { z } from 'zod';
import type { Db } from './db';
import { waitlistSignups, WAITLIST_LOCALES } from './db/schema';
import { createRateLimiter } from './rate-limit';

export { WAITLIST_LOCALES };
export type { WaitlistLocale } from './db/schema';

/** Change this when the data notice on the page changes, so each sign-up records what was agreed. */
export const CONSENT_VERSION = '2026-12-11';

export type WaitlistState =
  | { status: 'idle' }
  | { status: 'done' }
  | { status: 'error'; code: 'email' | 'consent' | 'rate' | 'failed'; email: string; consent: boolean };

export const waitlistInput = z.object({
  // Unicode addresses (umlauts) are valid for German users, so the default ASCII pattern is too strict.
  // NFC makes composed and decomposed umlauts one address; control and invisible characters are refused,
  // so they can't sneak a second entry past the unique index; the domain needs a dot.
  email: z.string().trim().normalize('NFC').toLowerCase().max(254)
    .pipe(z.email({ pattern: /^[^\s@"\p{C}]{1,64}@(?=[^@]{1,255}$)[^\s@\p{C}]+\.[^\s@\p{C}]*[^\s@\p{C}.]$/u })),
  locale: z.enum(WAITLIST_LOCALES),
  consent: z.literal(true),
});

/** Five tries per address in ten minutes, across at most 5,000 addresses at a time. */
export const signupLimiter = createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000, maxKeys: 5000 });

/** Adds the address once. An address already on the list is left as it is, and nothing tells the caller. */
export async function joinWaitlist(db: Db, input: z.infer<typeof waitlistInput>): Promise<void> {
  await db
    .insert(waitlistSignups)
    .values({ email: input.email, locale: input.locale, consentVersion: CONSENT_VERSION })
    .onConflictDoNothing({ target: waitlistSignups.email });
}
