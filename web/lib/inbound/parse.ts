import { compile } from 'html-to-text';
import PostalMime, { addressParser, decodeWords, type Address, type Email } from 'postal-mime';

const htmlToText = compile({
  wordwrap: false,
  limits: { maxDepth: 100 },
  selectors: [
    { selector: 'a', options: { hideLinkHrefIfSameAsText: true, linkBrackets: ['<', '>'] } },
    { selector: 'img', format: 'skip' },
  ],
});

const germanMonths = /\b(jan(?:uar)?|feb(?:ruar)?|märz?|maerz|mrz|apr(?:il)?|mai|jun(?:i)?|jul(?:i)?|aug(?:ust)?|sep(?:t(?:ember)?)?|okt(?:ober)?|nov(?:ember)?|dez(?:ember)?)\b\.?/i;
const englishMonth = new Map([
  ['jan', 'Jan'], ['feb', 'Feb'], ['mär', 'Mar'], ['mae', 'Mar'], ['mrz', 'Mar'], ['apr', 'Apr'],
  ['mai', 'May'], ['jun', 'Jun'], ['jul', 'Jul'], ['aug', 'Aug'], ['sep', 'Sep'],
  ['okt', 'Oct'], ['nov', 'Nov'], ['dez', 'Dec'],
]);

function forwardedDate(value: string): Date | null {
  let date = value
    .replace(/^[\p{L}.]+,\s*/u, '')
    .replace(/\s+(?:at|um)\s+/i, ' ')
    .replace(/\s+Uhr\b/i, '')
    .replace(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\b/, '$2/$1/$3')
    .replace(germanMonths, (month) => englishMonth.get(month.toLowerCase().slice(0, 3)) ?? month)
    .replace(/^(\d{1,2})\.\s+/, '$1 ')
    .replace(/\bCEST\b/i, '+0200')
    .replace(/\bCET\b/i, '+0100');
  // Inline forwards often omit the original timezone.
  if (!/(?:[+-]\d{2}:?\d{2}|Z|\b(?:GMT|UTC|[ECMP][SD]T))(?:\s*\([^)]*\))?$/i.test(date)) {
    date += ' +0000';
  }
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function sender(address: Address | undefined): string {
  if (!address?.address) return '';
  return address.name ? `${address.name} <${address.address}>` : address.address;
}

const FORWARD_MARKER = /^(?:-{2,}\s*(?:forwarded message|weitergeleitete nachricht)\s*-{2,}|begin forwarded message:|weitergeleitete nachricht:)$/i;
const FORWARD_SUBJECT = /^(?:fw|fwd|wg)\s*:/i;
const INLINE_HEADER = /^(from|von|date|datum|sent|gesendet|subject|betreff|to|an|cc|bcc|reply-to):\s*(.*)$/i;

function unwrapForward(subject: string, text: string) {
  const lines = text.split(/\r?\n/);
  const headerLine = (line: string) => line.replace(/^(?:[ \t]*>[ \t]?)+/, '').trim();
  const marker = lines.findIndex((line) => FORWARD_MARKER.test(headerLine(line)));
  if (marker === -1 && !FORWARD_SUBJECT.test(subject)) return null;

  const start = marker >= 0
    ? lines.findIndex((line, index) => index > marker && headerLine(line) !== '')
    : lines.findIndex((line) => /^(?:from|von):/i.test(headerLine(line)));
  if (start === -1) return null;

  const headers = new Map<string, string>();
  let bodyStart = start;
  for (let index = start; index < lines.length; index++) {
    const line = headerLine(lines[index]);
    if (!line) continue;
    const header = INLINE_HEADER.exec(line);
    if (!header) break;
    const [, label, value] = header;
    const key = label.toLowerCase();
    if (headers.has(key)) break;
    headers.set(key, value);
    bodyStart = index + 1;
  }

  const from = headers.get('from') ?? headers.get('von');
  const date = headers.get('date') ?? headers.get('datum') ?? headers.get('sent') ?? headers.get('gesendet');
  const originalSubject = headers.get('subject') ?? headers.get('betreff');
  if (!from || !date || originalSubject === undefined) return null;

  const address = from.replace(/\[mailto:([^\]\s]+)\]/gi, '<$1>');
  const originalSender = sender(addressParser(address)[0]);
  if (!originalSender) return null;
  return {
    from: originalSender,
    subject: decodeWords(originalSubject),
    text: lines.slice(bodyStart).join('\n').trim(),
    receivedAt: forwardedDate(date),
  };
}

interface GmailConfirmation {
  kind: 'gmail-confirmation';
  code: string;
  link: string;
}

const GMAIL_LINK = /\bhttps:\/\/(?:mail-settings|mail)\.google\.com\/mail\/vf-[\w%[\]-]+/i;
const GMAIL_CODE = /\b(?:confirmation code|bestätigungscode):[ \t]*(\d{6,12})\b/i;

function gmailConfirmation(email: Email, text: string): GmailConfirmation | null {
  if (email.from?.address?.toLowerCase() !== 'forwarding-noreply@google.com') return null;
  const htmlText = email.html && email.text?.trim() ? htmlToText(email.html) : '';
  const code = GMAIL_CODE.exec(text)?.[1] ?? GMAIL_CODE.exec(htmlText)?.[1] ?? /\(#(\d{6,12})\)/.exec(email.subject ?? '')?.[1];
  // Gmail puts the confirmation link before its cancellation link.
  const link = GMAIL_LINK.exec(text)?.[0] ?? GMAIL_LINK.exec(htmlText)?.[0];
  return code && link ? { kind: 'gmail-confirmation', code, link } : null;
}

export async function parseInbound(raw: string | Uint8Array | ArrayBuffer, now: Date) {
  const email = await PostalMime.parse(raw);
  const subject = email.subject ?? '';
  const text = email.text?.trim() || (email.html ? htmlToText(email.html).trim() : '');
  const date = email.date ? new Date(email.date) : now;
  const forwarded = unwrapForward(subject, text);
  return {
    mail: {
      messageId: email.messageId?.trim() || null,
      from: forwarded?.from ?? sender(email.from),
      subject: forwarded?.subject ?? subject,
      text: forwarded?.text ?? text,
      receivedAt: forwarded?.receivedAt ?? (Number.isNaN(date.getTime()) ? now : date),
    },
    confirmation: gmailConfirmation(email, text),
  };
}
