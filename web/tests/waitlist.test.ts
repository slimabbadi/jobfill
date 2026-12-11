import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { joinWaitlistAction } from '@/app/(site)/[locale]/actions';
import SiteLayout from '@/app/(site)/[locale]/layout';
import Landing from '@/app/(site)/[locale]/page';
import * as schema from '@/lib/db/schema';
import { createRateLimiter } from '@/lib/rate-limit';
import { CONSENT_VERSION, signupLimiter, type WaitlistState } from '@/lib/waitlist';

const { getDb, getHeaders, viewer, requireOwner } = vi.hoisted(() => ({
  getDb: vi.fn(),
  getHeaders: vi.fn(),
  viewer: vi.fn(),
  requireOwner: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get db() { return getDb(); } }));
vi.mock('@/lib/auth', () => ({ viewer, requireOwner }));
vi.mock('next/headers', () => ({ headers: getHeaders }));

const memory = new PGlite();
const db = drizzle(memory, { schema });
beforeAll(async () => {
  await migrate(db, { migrationsFolder: 'drizzle' });
});
afterAll(() => memory.close());
beforeEach(async () => {
  getDb.mockReturnValue(db);
  getHeaders.mockResolvedValue(new Headers({ 'cf-connecting-ip': '203.0.113.7' }));
  signupLimiter.reset();
  await db.delete(schema.waitlistSignups);
});

const idle: WaitlistState = { status: 'idle' };
function submit(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries({ locale: 'de', consent: 'on', ...fields })) form.set(name, value);
  return joinWaitlistAction(idle, form);
}
const rows = () => db.select().from(schema.waitlistSignups);

it('stores a trimmed, lowercased address with its language and consent version', async () => {
  expect(await submit({ email: '  Max.Mustermann@Example.DE ', locale: 'de' })).toEqual({ status: 'done' });
  const [row] = await rows();
  expect(row).toMatchObject({ email: 'max.mustermann@example.de', locale: 'de', consentVersion: CONSENT_VERSION, confirmedAt: null });
  expect(row.createdAt).toBeInstanceOf(Date);
});

it('accepts addresses with umlauts', async () => {
  expect(await submit({ email: 'jürgen@bürger.de' })).toEqual({ status: 'done' });
  expect((await rows())[0].email).toBe('jürgen@bürger.de');
});

it('answers a repeat sign-up like a new one and keeps the first entry', async () => {
  const first = await submit({ email: 'a@example.com', locale: 'en' });
  const second = await submit({ email: ' A@EXAMPLE.com', locale: 'de' });
  expect(second).toEqual(first);
  const stored = await rows();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ email: 'a@example.com', locale: 'en' });
});

it('drops a filled honeypot without storing anything or answering differently', async () => {
  const honest = await submit({ email: 'real@example.com' });
  const bot = await submit({ email: 'bot@example.com', website: 'https://spam.example' });
  expect(bot).toEqual(honest);
  expect((await rows()).map((row) => row.email)).toEqual(['real@example.com']);
});

it('rejects input that is not valid and stores nothing', async () => {
  expect(await submit({ email: 'not-an-address' })).toEqual({ status: 'error', code: 'email', email: 'not-an-address' });
  expect(await submit({ email: '' })).toMatchObject({ code: 'email' });
  expect(await submit({ email: `${'a'.repeat(250)}@example.com` })).toMatchObject({ code: 'email' });
  expect(await submit({ email: 'a@example.com', consent: 'off' })).toMatchObject({ code: 'consent', email: 'a@example.com' });
  expect(await submit({ email: 'a@example.com', locale: 'fr' })).toMatchObject({ code: 'failed' });
  expect(await rows()).toHaveLength(0);
});

it('reports a database failure without a stack and stores nothing', async () => {
  getDb.mockReturnValue({ insert: () => { throw new Error('connection refused'); } });
  expect(await submit({ email: 'a@example.com' })).toEqual({ status: 'error', code: 'failed', email: 'a@example.com' });
});

it('limits sign-ups per address of the caller, whatever the email says', async () => {
  for (let i = 0; i < 5; i += 1) expect((await submit({ email: `p${i}@example.com` })).status).toBe('done');
  expect(await submit({ email: 'p6@example.com' })).toMatchObject({ status: 'error', code: 'rate' });
  expect(await rows()).toHaveLength(5);

  getHeaders.mockResolvedValue(new Headers({ 'x-forwarded-for': '198.51.100.9, 10.0.0.1' }));
  expect((await submit({ email: 'other@example.com' })).status).toBe('done');
});

it('keeps the limiter bounded however many callers arrive', () => {
  const limiter = createRateLimiter({ limit: 2, windowMs: 1000, maxKeys: 3 });
  for (let i = 0; i < 100; i += 1) limiter.allow(`ip-${i}`, 0);
  expect(limiter.size).toBe(3);
  expect(limiter.allow('ip-99', 1)).toBe(true);
  expect(limiter.allow('ip-99', 2)).toBe(false);
  // The window ends, and the key starts again.
  expect(limiter.allow('ip-99', 1001)).toBe(true);
  // Expired keys leave before live ones.
  limiter.allow('late', 1002);
  expect(limiter.size).toBeLessThanOrEqual(3);
});

it.each([['en', 'Fill in applications faster'], ['de', 'Bewerbungen schneller ausfüllen']])(
  'serves /%s without asking who is signed in or touching the database',
  async (locale, headline) => {
    getDb.mockImplementation(() => { throw new Error('the waitlist page must not read the database'); });
    const params = Promise.resolve({ locale });
    const html = renderToStaticMarkup(
      await SiteLayout({ params, children: await Landing({ params } as Parameters<typeof Landing>[0]) } as Parameters<typeof SiteLayout>[0]),
    );
    expect(html).toContain(`lang="${locale}"`);
    expect(html).toContain(headline);
    expect(html).toContain('name="website"');
    expect(html).toContain(`href="/${locale === 'en' ? 'de' : 'en'}"`);
    expect(viewer).not.toHaveBeenCalled();
    expect(requireOwner).not.toHaveBeenCalled();
  },
);

it('does not serve other languages', async () => {
  await expect(SiteLayout({ params: Promise.resolve({ locale: 'fr' }), children: null } as Parameters<typeof SiteLayout>[0])).rejects.toThrow();
});
