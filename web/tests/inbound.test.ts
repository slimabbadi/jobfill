import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { generateAddressToken, matchesAddressToken, parseInboundRecipient } from '@/lib/inbound/address';
import { classifyInbound } from '@/lib/inbound/ingest';
import { MAX_CLOCK_SKEW_MS, verifyInboundSignature } from '@/lib/inbound/signature';

const now = new Date('2026-12-11T12:00:00Z');
const domain = 'in.example.com';
const token = '7f3k9q2m46t8wxyz';
const recipient = `u-${token}@${domain}`;
const fixture = (name: string) => readFile(new URL(`./fixtures/inbound/${name}.eml`, import.meta.url));

describe('forwarding address', () => {
  it('issues distinct lowercase tokens without ambiguous characters and accepts them at the configured domain', () => {
    const tokens = Array.from({ length: 64 }, generateAddressToken);
    expect(new Set(tokens).size).toBe(tokens.length);
    for (const token of tokens) {
      expect(token).toMatch(/^[23456789abcdefghjkmnpqrstvwxyz]{16}$/);
      expect(parseInboundRecipient(`u-${token}@IN.EXAMPLE.COM`, domain)).toBe(token);
    }
  });

  it.each([
    'u-short@in.example.com',
    'u-7f3k9q2m46t8wxy0@in.example.com',
    'u-7F3k9q2m46t8wxyz@in.example.com',
    'u-7f3k9q2m46t8wxyz+extra@in.example.com',
    'u-7f3k9q2m46t8wxyz@in.example.com.evil.example.com',
    'u-7f3k9q2m46t8wxyz@in.example.com\n',
  ])('rejects %s', (address) => {
    expect(parseInboundRecipient(address, domain)).toBeNull();
  });

  it('compares valid tokens and rejects malformed tokens', () => {
    expect(matchesAddressToken(token, token)).toBe(true);
    expect(matchesAddressToken(token, '7f3k9q2m46t8wxyy')).toBe(false);
    expect(matchesAddressToken(token, token + '\n')).toBe(false);
  });
});

describe('inbound signature', () => {
  const signed = {
    timestamp: String(now.getTime()),
    recipient,
    signature: '470cb2d9de10c6c19d7ba70114a0b780346e59a65c021cb26d417e795ccd8bfa',
    body: Uint8Array.from([70, 114, 111, 109, 58, 32, 228, 13, 10]),
    secret: 'test-secret',
    now,
  };

  it('accepts the same binary request signed by the Worker at the edge of the clock window', () => {
    expect(verifyInboundSignature(signed)).toBe(true);
    expect(verifyInboundSignature({ ...signed, now: new Date(+now + MAX_CLOCK_SKEW_MS) })).toBe(true);
  });

  it.each([
    { secret: 'wrong-secret' },
    { recipient: 'u-7f3k9q2m46t8wxyy@in.example.com' },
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
  it('keeps auto-forwarded headers and prefers UTF-8 plain text to the HTML alternative', async () => {
    expect(await classifyInbound(await fixture('auto-forwarded-rejection'), now)).toMatchObject({
      kind: 'mail',
      mail: {
        messageId: '<fichtenwerk-127@example.de>',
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
    const result = await classifyInbound(await fixture('gmail-manual-interview'), now);
    expect(result).toMatchObject({
      kind: 'mail',
      mail: {
        from: 'Cedar Hiring Team <jobs@example.com>',
        subject: 'Application for Backend Engineer',
        messageId: '<manual-gmail-731@example.com>',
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
  ])('unwraps %s', async (marker, from, date, subject, value) => {
    const raw = `From: applicant@example.com
Subject: Fwd: Application

${marker}
${from}: Cedar Hiring <jobs@example.com>
${date}: ${value}
${subject}: Application for Backend Engineer

We'd like to invite you to an interview.
`;
    expect(await classifyInbound(raw, now)).toMatchObject({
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
    expect(await classifyInbound(await fixture('outlook-manual-german'), now)).toMatchObject({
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
    expect(await classifyInbound(await fixture('base64-html-receipt'), now)).toMatchObject({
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
    expect(await classifyInbound(await fixture('iso-8859-1-subject'), now)).toMatchObject({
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
    const result = await classifyInbound('From: news@example.com\nDate: unknown\n\nSee this week’s update.', now);
    expect(result).toMatchObject({ kind: 'mail', mail: { receivedAt: now, messageId: null }, mentionsJob: false });
  });
});

describe('Gmail forwarding confirmation', () => {
  it('extracts the code and chooses the confirmation link ahead of the cancellation link', async () => {
    expect(await classifyInbound(await fixture('gmail-confirmation'), now)).toEqual({
      kind: 'gmail-confirmation',
      code: '012345678',
      link: 'https://mail-settings.google.com/mail/vf-%5Bsynthetic-confirm%5D-example',
    });
  });

  it('extracts a German code and a link carried only in an HTML anchor', async () => {
    const raw = `From: Gmail <forwarding-noreply@google.com>
Subject: Gmail-Weiterleitungsbestätigung
Content-Type: text/html; charset=UTF-8

<p>Bestätigungscode: <strong>012345678</strong></p>
<p><a href="https://mail.google.com/mail/vf-%5Bsynthetic%5D-example">Weiterleitung bestätigen</a></p>
`;
    expect(await classifyInbound(raw, now)).toEqual({
      kind: 'gmail-confirmation',
      code: '012345678',
      link: 'https://mail.google.com/mail/vf-%5Bsynthetic%5D-example',
    });
  });

  it.each([
    ['forwarding-noreply@google.com', 'forwarding-noreply@example.com'],
    ['mail-settings.google.com', 'mail-settings.google.com.example.com'],
  ])('requires the Gmail sender and a Gmail confirmation URL (%s)', async (before, after) => {
    const raw = (await fixture('gmail-confirmation')).toString('utf8').replaceAll(before, after);
    expect(await classifyInbound(raw, now)).toMatchObject({ kind: 'mail', mentionsJob: false });
  });
});
