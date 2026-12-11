import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { generateAddressToken, parseInboundRecipient } from '@/lib/inbound/address';
import { classifyInbound } from '@/lib/inbound/ingest';
import { MAX_INBOUND_BYTES } from '@/lib/inbound/protocol';
import { MAX_CLOCK_SKEW_MS, verifyInboundSignature } from '@/lib/inbound/signature';

const now = new Date('2026-12-11T12:00:00Z');
const domain = 'inbox.example.net';
const token = '7f3k9q2m46t8wxyz';
const recipient = `u-${token}@${domain}`;
const owner = { ownAddresses: ['Applicant@Example.com', 'mara@example.de'] };
const auth = (domain: string) => `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}`;
const classify = (raw: Parameters<typeof classifyInbound>[0]) => classifyInbound(raw, now, owner);
const fixture = (name: string) => readFile(new URL(`./fixtures/inbound/${name}.eml`, import.meta.url));

describe('forwarding address', () => {
  it('issues distinct lowercase tokens without ambiguous characters and accepts them at the configured domain', () => {
    const tokens = Array.from({ length: 64 }, generateAddressToken);
    expect(new Set(tokens).size).toBe(tokens.length);
    for (const token of tokens) {
      expect(token).toMatch(/^[23456789abcdefghjkmnpqrstvwxyz]{16}$/);
      expect(parseInboundRecipient(`u-${token}@INBOX.EXAMPLE.NET`, domain)).toBe(token);
      expect(parseInboundRecipient(`U-${token.toUpperCase()}@INBOX.EXAMPLE.NET`, domain)).toBe(token);
    }
  });

  it.each([
    'u-short@inbox.example.net',
    'u-7f3k9q2m46t8wxy0@inbox.example.net',
    'u-7f3k9q2m46t8wxyz+extra@inbox.example.net',
    'u-7f3k9q2m46t8wxyz@inbox.example.net.evil.example.com',
    'u-7f3k9q2m46t8wxyz@inbox.example.net\n',
  ])('rejects %s', (address) => {
    expect(parseInboundRecipient(address, domain)).toBeNull();
  });
});

describe('inbound signature', () => {
  const signed = {
    timestamp: String(now.getTime()),
    recipient,
    domain,
    signature: '71c38f466b6d9c9873b1972920170bdbabef77b2b4f051e4a19dae7bada97745',
    body: Uint8Array.from([70, 114, 111, 109, 58, 32, 228, 13, 10]),
    secret: 'test-secret',
    now,
  };

  it('accepts the same binary request signed by the Worker at the edge of the clock window', () => {
    expect(verifyInboundSignature(signed)).toBe(true);
    expect(verifyInboundSignature({ ...signed, now: new Date(+now + MAX_CLOCK_SKEW_MS) })).toBe(true);
  });

  it('rejects a correctly signed request for a different domain', () => {
    const other = `${recipient}.example.org`;
    const signature = createHmac('sha256', signed.secret).update(`${signed.timestamp}.${other}.`).update(signed.body).digest('hex');
    expect(verifyInboundSignature({ ...signed, recipient: other, signature })).toBe(false);
  });

  it('accepts an in-flight request signed with the previous secret', () => {
    expect(verifyInboundSignature({ ...signed, secret: 'new-key', previousSecret: signed.secret })).toBe(true);
  });

  it.each([
    { secret: 'wrong-secret' },
    { recipient: `u-7f3k9q2m46t8wxyy@${domain}` },
    { body: Uint8Array.from([70, 114, 111, 109, 58, 32, 229, 13, 10]) },
    { timestamp: String(+now - 1000) },
    { timestamp: `0${+now}` },
    { signature: signed.signature.slice(1) },
    { signature: 'x'.repeat(64) },
    { now: new Date(+now + MAX_CLOCK_SKEW_MS + 1) },
    { now: new Date(+now - MAX_CLOCK_SKEW_MS - 1) },
  ])('rejects altered, malformed, expired or future requests (%o)', (change) => {
    expect(verifyInboundSignature({ ...signed, ...change })).toBe(false);
  });
});

describe('inbound mail', () => {
  const forward = `---------- Forwarded message ---------\nFrom: Hiring <recruiting@example.org>\nDate: Tue, Dec 1, 2026 at 10:15 AM\nSubject: Application\n\nThank you.\n`;
  const outerDate = 'Wed, 2 Dec 2026 09:30:00 -0500';
  // Bounded work stays well under a second on loaded CI; each unbounded regression below takes seconds.
  const UNBOUNDED_MS = 2_000;

  it.each([
    ['stranger@example.org', auth('example.org')],
    ['colleague@example.com', auth('example.com')],
    ['applicant@example.com', ''],
    ['applicant@example.com', auth('example.org')],
    ['applicant@example.com', `Authentication-Results: mx.cloudflare.net; dmarc=fail header.from=example.com\n${auth('example.com')}`],
  ])('keeps the outer sender for a forward from %s with authentication %j', async (from, authentication) => {
    const raw = `${authentication ? `${authentication}\n` : ''}From: ${from}\nSubject: Fwd: Application\n\n${forward}`;
    expect(await classify(raw)).toMatchObject({ kind: 'mail', mail: { from, forwardedByOwner: false } });
  });

  it.each([
    forward.replace(/^.+$/gm, '> $&'),
    `On Tuesday, Applicant wrote:\n${forward}`,
    `Am Dienstag schrieb Applicant:\n${forward}`,
  ])('keeps an authenticated owner reply when the forward is quoted (%#)', async (quoted) => {
    const raw = `${auth('example.com')}\nFrom: applicant@example.com\nSubject: Fwd: Application\n\nMy reply.\n\n${quoted}`;
    expect(await classify(raw)).toMatchObject({
      kind: 'mail', mail: { from: 'applicant@example.com', forwardedByOwner: false },
    });
  });

  it('uses the outer Date offset for a forwarded date without a timezone', async () => {
    const raw = `${auth('example.com')}\nFrom: applicant@example.com\nDate: ${outerDate}\n\n${forward}`;
    expect(await classify(raw)).toMatchObject({
      kind: 'mail', mail: { receivedAt: new Date('2026-12-01T15:15:00Z'), forwardedByOwner: true },
    });
  });

  it('caps a future forwarded date at the outer Date', async () => {
    const raw = `${auth('example.com')}\nFrom: applicant@example.com\nDate: ${outerDate}\n\n${forward.replace('Dec 1', 'Dec 8')}`;
    expect(await classify(raw)).toMatchObject({ kind: 'mail', mail: { receivedAt: new Date(outerDate) } });
  });

  it('rejects an oversized inline date before date parsing on a 5 MiB message', async () => {
    const headers = `${auth('example.com')}\nFrom: applicant@example.com\nSubject: Fwd: Application\n\n`;
    const message = headers + forward.replace('2026 at', `2026${' '.repeat(80_000)}x at`);
    const raw = message.padEnd(MAX_INBOUND_BYTES, 'x');
    const start = performance.now();
    const result = await classify(raw);
    const elapsed = performance.now() - start;
    expect(result).toMatchObject({
      kind: 'mail', mail: { from: 'applicant@example.com', forwardedByOwner: false, receivedAt: now },
    });
    expect(elapsed).toBeLessThan(UNBOUNDED_MS);
  });

  it('bounds classification time for deeply nested HTML', async () => {
    const html = '<p>Visible text</p>' + '<div>'.repeat(220_000) + 'Nested content' + '</div>'.repeat(220_000);
    const start = performance.now();
    const result = await classify(`From: news@example.com\nContent-Type: text/html\n\n${html}`);
    const elapsed = performance.now() - start;
    expect(result).toMatchObject({ kind: 'mail', mail: { text: expect.stringMatching(/^Visible text\b/) } });
    expect(elapsed).toBeLessThan(UNBOUNDED_MS);
  });

  it('ignores anchor destinations in classification text', async () => {
    const raw = 'From: news@example.com\nContent-Type: text/html\n\n<p><a href="https://example.com/interview">Read more</a></p>';
    expect(await classify(raw)).toMatchObject({ kind: 'mail', mail: { text: 'Read more' } });
  });

  it('limits the text passed to classification after HTML conversion', async () => {
    const raw = `From: news@example.com\nContent-Type: text/html\n\n<p>${'x'.repeat(4_000)} We'd like to invite you to an interview.</p>`;
    expect(await classify(raw)).toMatchObject({ kind: 'mail', mail: { text: 'x'.repeat(4_000) }, mentionsJob: false });
  });

  it('uses the original bytes for dedupe when Message-ID is absent', async () => {
    const raw = 'From: news@example.com\r\n\r\nA plain message.\r\n';
    const first = await classify(Buffer.from(raw));
    expect(first).toMatchObject({ kind: 'mail', mail: { dedupeKey: 'sha256:af58a111e5097e043f2ceef3cae1690531aa4f379b50f4dcbb5b2572964449c2' } });
    expect(await classify(Buffer.from(raw))).toEqual(first);
    expect(await classify(raw.replaceAll('\r\n', '\n'))).not.toEqual(first);
  });

  it('shares a secondary dedupe key across manual forwards of the same original message', async () => {
    const raw = `${auth('example.com')}\nFrom: applicant@example.com\nDate: ${outerDate}\nMessage-ID: <manual-1@example.com>\n\n${forward}`;
    const first = await classify(raw);
    const second = await classify(raw.replace('manual-1', 'manual-2'));
    expect(first).toMatchObject({ kind: 'mail', mail: { dedupeKey: 'message-id:<manual-1@example.com>', forwardDedupeKey: expect.any(String) } });
    expect(second).toMatchObject({ kind: 'mail', mail: { dedupeKey: 'message-id:<manual-2@example.com>' } });
    if (first.kind === 'mail' && second.kind === 'mail') {
      expect(second.mail.forwardDedupeKey).toBe(first.mail.forwardDedupeKey);
    }
  });

  it('keeps auto-forwarded headers and prefers UTF-8 plain text to the HTML alternative', async () => {
    expect(await classify(await fixture('auto-forwarded-rejection'))).toMatchObject({
      kind: 'mail',
      mail: {
        messageId: '<fichtenwerk-127@example.de>',
        forwardedByOwner: false,
        forwardDedupeKey: null,
        from: 'Fichtenwerk Recruiting <bewerbung@example.de>',
        subject: 'Ihre Bewerbung als Data Engineer',
        receivedAt: new Date('2026-12-01T09:01:14Z'),
        text: expect.stringContaining('für andere Kandidaten entschieden'),
        company: 'Fichtenwerk',
        role: 'Data Engineer',
      },
      meaning: { meaning: 'rejected' },
      mentionsJob: true,
    });
  });

  it('uses the original message in a manual Gmail forward', async () => {
    const result = await classify(await fixture('gmail-manual-interview'));
    expect(result).toMatchObject({
      kind: 'mail',
      mail: {
        from: 'Cedar Hiring Team <jobs@example.com>',
        subject: 'Application for Backend Engineer',
        messageId: '<manual-gmail-731@example.com>',
        forwardedByOwner: true,
        receivedAt: new Date('2026-12-01T10:15:00Z'),
        text: expect.stringMatching(/^Hi Morgan,\s+We'd like to invite you/),
        company: 'Cedar',
        role: 'Backend Engineer',
      },
      meaning: { meaning: 'interview' },
      mentionsJob: true,
    });
  });

  it.each([
    ['Begin forwarded message:', 'From', 'Date', 'Subject', 'Tue, Dec 1, 2026 at 10:15 AM -0500'],
    ['---------- Weitergeleitete Nachricht ----------', 'Von', 'Datum', 'Betreff', 'Di., 1. Dez. 2026 um 16:15 Uhr CET'],
    ['-----Original Message-----', 'From', 'Sent', 'Subject', 'Tuesday, December 1, 2026 10:15 AM -0500'],
    ['-----Ursprüngliche Nachricht-----', 'Von', 'Gesendet', 'Betreff', 'Di., 1. Dez. 2026 um 16:15 Uhr CET'],
  ])('unwraps %s', async (marker, from, date, subject, value) => {
    const raw = `${auth('example.com')}
From: applicant@example.com
Subject: Application

${marker}
${from}: Cedar Hiring <jobs@example.com>
${date}: ${value}
${subject}: Application for Backend Engineer

We'd like to invite you to an interview.
`;
    expect(await classify(raw)).toMatchObject({
      kind: 'mail',
      mail: {
        from: 'Cedar Hiring <jobs@example.com>',
        subject: 'Application for Backend Engineer',
        receivedAt: new Date('2026-12-01T15:15:00Z'),
      },
      meaning: { meaning: 'interview' },
    });
  });

  it('uses German Outlook headers in an HTML forward', async () => {
    expect(await classify(await fixture('outlook-manual-german'))).toMatchObject({
      kind: 'mail',
      mail: {
        from: 'Elbwerk Recruiting <jobs@example.de>',
        subject: 'Bewerbung als Produktdesignerin',
        receivedAt: new Date('2026-12-01T09:15:00Z'),
        company: 'Elbwerk',
        role: 'Produktdesignerin',
      },
      meaning: { meaning: 'interview' },
    });
  });

  it('turns the base64 HTML-only receipt into decoded body text', async () => {
    expect(await classify(await fixture('base64-html-receipt'))).toMatchObject({
      kind: 'mail',
      mail: {
        text: expect.stringContaining('We received your application & will review it shortly.'),
        company: 'Birch Labs',
        role: 'Platform Engineer',
      },
      meaning: { meaning: 'received' },
    });
  });

  it('decodes ISO-8859-1 headers and body', async () => {
    expect(await classify(await fixture('iso-8859-1-subject'))).toMatchObject({
      kind: 'mail',
      mail: {
        from: 'Küstenwerk Recruiting <jobs@example.de>',
        subject: 'Bewerbung als Küchenplaner',
        text: expect.stringContaining('Danke für Ihr Interesse.'),
        company: 'Küstenwerk',
        role: 'Küchenplaner',
      },
      meaning: { meaning: 'received' },
    });
  });

  it('falls back to arrival time when the Date header is unusable', async () => {
    const result = await classify('From: news@example.com\nDate: unknown\n\nSee this week’s update.');
    expect(result).toMatchObject({ kind: 'mail', mail: { receivedAt: now, messageId: null }, mentionsJob: false });
  });
});

describe('Gmail forwarding confirmation', () => {
  it.each([
    '',
    'Authentication-Results: other.example.com; dmarc=pass header.from=google.com\n',
    'Authentication-Results: mx.cloudflare.net; dmarc=fail header.from=google.com\n',
    'Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=example.com\n',
    'Authentication-Results: mx.cloudflare.net; dkim=pass (comment; dmarc=pass header.from=google.com;)\n',
    'Authentication-Results: mx.cloudflare.net; dmarc=pass reason="header.from=google.com" header.from=example.com\n',
    'Authentication-Results: mx.cloudflare.net; dmarc=fail header.from=google.com; dmarc=pass header.from=google.com\n',
  ])('keeps a confirmation untrusted when the first authentication header is unusable (%#)', async (first) => {
    const raw = (await fixture('gmail-confirmation')).toString('utf8');
    const authentication = first ? `${first}${auth('google.com')}\n` : '';
    expect(await classify(authentication + raw)).toEqual({
      kind: 'suspicious-confirmation', requestingAddress: 'applicant@example.com',
    });
  });

  it('keeps a genuine confirmation for a different Gmail mailbox untrusted', async () => {
    const raw = (await fixture('gmail-confirmation')).toString('utf8').replaceAll('applicant@example.com', 'stranger@example.org');
    expect(await classify(`${auth('google.com')}\n${raw}`)).toEqual({
      kind: 'suspicious-confirmation', requestingAddress: 'stranger@example.org',
    });
  });

  it('extracts the code and chooses the confirmation link ahead of the cancellation link', async () => {
    const raw = await fixture('gmail-confirmation');
    const headers = `Authentication-Results: mx.cloudflare.net;\r\n dkim=pass header.d=google.com;\r\n dmarc=pass (policy (nested; comment)) header.from="google.com" policy.dmarc=reject\r\nAuthentication-Results: mx.cloudflare.net; dmarc=fail header.from=google.com\r\n`;
    expect(await classify(Buffer.concat([Buffer.from(headers), raw]))).toEqual({
      kind: 'gmail-confirmation',
      code: '012345678',
      link: 'https://mail-settings.google.com/mail/vf-%5Bsynthetic-confirm%5D-example',
      requestingAddress: 'applicant@example.com',
    });
  });

  it('extracts a German requester and code and a link carried only in an HTML anchor', async () => {
    const raw = `${auth('google.com')}
From: Gmail <forwarding-noreply@google.com>
Subject: Gmail-Weiterleitungsbestätigung - E-Mails von mara@example.de empfangen
Content-Type: text/html; charset=UTF-8

<p>Bestätigungscode: <strong>012345678</strong></p>
<p><a href="https://mail.google.com/mail/vf-%5Bsynthetic%5D-example">Weiterleitung bestätigen</a></p>
`;
    expect(await classify(raw)).toEqual({
      kind: 'gmail-confirmation',
      code: '012345678',
      link: 'https://mail.google.com/mail/vf-%5Bsynthetic%5D-example',
      requestingAddress: 'mara@example.de',
    });
  });

  it('uses the body requester when the subject omits it', async () => {
    const raw = (await fixture('gmail-confirmation')).toString('utf8').replace(' - Receive Mail from applicant@example.com', '');
    expect(await classify(`${auth('google.com')}\n${raw}`)).toMatchObject({
      kind: 'gmail-confirmation', requestingAddress: 'applicant@example.com',
    });
  });

  it.each([
    ['forwarding-noreply@google.com', 'forwarding-noreply@example.com'],
    ['mail-settings.google.com', 'mail-settings.google.com.example.com'],
  ])('requires the Gmail sender and a Gmail confirmation URL (%s)', async (before, after) => {
    const raw = (await fixture('gmail-confirmation')).toString('utf8').replaceAll(before, after);
    expect(await classify(`${auth('google.com')}\n${raw}`)).toMatchObject({ kind: 'mail', mentionsJob: false });
  });
});
