import { createHash } from 'node:crypto';
import { compile } from 'html-to-text';
import PostalMime, { addressParser, decodeWords, type Address } from 'postal-mime';
import { authenticatesFromDomain } from './authentication';

const MAX_HTML_CHARS = 64 * 1024;
const MAX_FORWARD_SCAN_CHARS = 64 * 1024;
const MAX_INLINE_LINE_CHARS = 512;
const MAX_INLINE_VALUE_CHARS = 200;

const htmlOptions = { wordwrap: false, limits: { maxDepth: 100 } } as const;
const htmlToText = compile({
  ...htmlOptions,
  selectors: [
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'img', format: 'skip' },
  ],
});
const confirmationHtmlToText = compile({
  ...htmlOptions,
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
const DATE_ZONE = /([+-]\d{2}:?\d{2}|(?<=[\d ])Z|\b(?:GMT|UTC|[ECMP][SD]T))$/i;
const ZONE_OFFSETS = new Map([
  ['Z', '+0000'], ['GMT', '+0000'], ['UTC', '+0000'],
  ['EST', '-0500'], ['EDT', '-0400'], ['CST', '-0600'], ['CDT', '-0500'],
  ['MST', '-0700'], ['MDT', '-0600'], ['PST', '-0800'], ['PDT', '-0700'],
]);

function dateOffset(date: string): string | undefined {
  const zone = DATE_ZONE.exec(date.replace(/\([^()]*\)$/, '').trimEnd())?.[1]?.toUpperCase();
  return zone && (ZONE_OFFSETS.get(zone) ?? zone);
}

function forwardedDate(value: string, outerOffset: string | undefined): Date | null {
  let date = value
    .replace(/\s+/g, ' ')
    .replace(/^[\p{L}.]+, */u, '')
    .replace(/ (?:at|um) /i, ' ')
    .replace(/ Uhr\b/i, '')
    .replace(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\b/, '$2/$1/$3')
    .replace(germanMonths, (month) => englishMonth.get(month.toLowerCase().slice(0, 3)) ?? month)
    .replace(/^(\d{1,2})\. /, '$1 ')
    .replace(/\bCEST\b/i, '+0200')
    .replace(/\bCET\b/i, '+0100');
  if (!dateOffset(date)) {
    if (!outerOffset) return null;
    date += /^\d{4}-\d{2}-\d{2}T/.test(date) ? outerOffset : ` ${outerOffset}`;
  }
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function sender(address: Address | undefined): string {
  if (!address?.address) return '';
  return address.name ? `${address.name} <${address.address}>` : address.address;
}

const FORWARD_MARKER = /^(?:-{2,} *(?:forwarded message|weitergeleitete nachricht|original message|ursprüngliche nachricht) *-{2,}|begin forwarded message:|weitergeleitete nachricht:)$/i;
const FORWARD_SUBJECT = /^(?:fw|fwd|wg)\s*:/i;
const REPLY_HEADER = /^(?:on .+ wrote:|am .+ schrieb(?: .*)?:)$/i;
const INLINE_HEADER = /^(from|von|date|datum|sent|gesendet|subject|betreff|to|an|cc|bcc|reply-to):\s*(.*)$/i;

function* unquotedLines(text: string, offset = 0) {
  while (offset < text.length) {
    const newline = text.indexOf('\n', offset);
    const end = newline === -1 ? text.length : newline;
    if (end - offset > MAX_INLINE_LINE_CHARS) return;
    const line = text.slice(offset, end).trim();
    if (line.startsWith('>') || REPLY_HEADER.test(line)) return;
    yield { line, start: offset, next: end + 1 };
    offset = end + 1;
  }
}

function unwrapForward(subject: string, text: string, outerOffset: string | undefined) {
  const scanEnd = text.length <= MAX_FORWARD_SCAN_CHARS ? text.length : text.lastIndexOf('\n', MAX_FORWARD_SCAN_CHARS - 1) + 1;
  const top = text.slice(0, scanEnd);
  const hasForwardSubject = FORWARD_SUBJECT.test(subject.slice(0, MAX_INLINE_VALUE_CHARS));
  let start: number | undefined;
  for (const { line, start: lineStart, next } of unquotedLines(top)) {
    if (FORWARD_MARKER.test(line)) {
      start = next;
      break;
    }
    if (start === undefined && hasForwardSubject && /^(?:from|von):/i.test(line)) start = lineStart;
  }
  if (start === undefined) return null;

  const headers = new Map<string, string>();
  let bodyStart = start;
  for (const { line, next } of unquotedLines(top, start)) {
    if (!line && !headers.size) continue;
    const header = INLINE_HEADER.exec(line);
    if (!header) break;
    const [, label, value] = header;
    const key = label.toLowerCase();
    if (value.length > MAX_INLINE_VALUE_CHARS || headers.has(key)) return null;
    headers.set(key, value);
    bodyStart = next;
  }

  const from = headers.get('from') ?? headers.get('von');
  const date = headers.get('date') ?? headers.get('datum') ?? headers.get('sent') ?? headers.get('gesendet');
  const originalSubject = headers.get('subject') ?? headers.get('betreff');
  if (!from || !date || originalSubject === undefined) return null;

  const address = from.replace(/\[mailto:([^\]\s]+)\]/gi, '<$1>');
  const original = addressParser(address)[0];
  if (!original?.address) return null;
  return {
    from: sender(original),
    address: original.address.toLowerCase(),
    subject: decodeWords(originalSubject),
    text: text.slice(bodyStart).trim(),
    date: forwardedDate(date, outerOffset),
  };
}

type Confirmation =
  | { kind: 'gmail-confirmation'; code: string; link: string; requestingAddress: string }
  | { kind: 'suspicious-confirmation'; requestingAddress: string | null };

const GMAIL_SENDER = 'forwarding-noreply@google.com';
const GMAIL_LINK = /\bhttps:\/\/(?:mail-settings|mail)\.google\.com\/mail\/vf-[\w%[\]-]+/i;
const GMAIL_CODE = /\b(?:confirmation code|bestätigungscode):[ \t]*(\d{6,12})\b/i;
const MAILBOX = String.raw`<?([a-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+)>?`;
const REQUEST_SUBJECT = new RegExp(String.raw`\b(?:receive (?:mail|e-?mails) from|(?:e-mails|nachrichten) (?:(?:empfangen|erhalten) )?von) +${MAILBOX}(?: +(?:empfangen|erhalten))? *$`, 'i');
const REQUEST_BODY = new RegExp(String.raw`^${MAILBOX}\s+(?:(?:has )?requested to automatically forward|requested automatic forwarding|hat (?:angefordert|angefragt|beantragt|darum gebeten)|möchte)\b`, 'im');

function gmailConfirmation(subject: string, text: string, html: string, authenticated: boolean, ownAddresses: Set<string>): Confirmation | null {
  const boundedSubject = subject.length <= 998 ? subject : '';
  const boundedText = text.slice(0, MAX_FORWARD_SCAN_CHARS);
  const subjectAddress = REQUEST_SUBJECT.exec(boundedSubject)?.[1]?.toLowerCase();
  let bodyAddress = REQUEST_BODY.exec(boundedText)?.[1]?.toLowerCase();
  let code = GMAIL_CODE.exec(boundedText)?.[1];
  // Gmail puts the confirmation link before its cancellation link.
  let link = GMAIL_LINK.exec(boundedText)?.[0];
  if (html && (!code || !link || !bodyAddress)) {
    const htmlText = confirmationHtmlToText(html);
    code ??= GMAIL_CODE.exec(htmlText)?.[1];
    link ??= GMAIL_LINK.exec(htmlText)?.[0];
    bodyAddress ??= REQUEST_BODY.exec(htmlText)?.[1]?.toLowerCase();
  }
  code ??= /\(#(\d{6,12})\)/.exec(boundedSubject)?.[1];
  if (!code || !link) return null;
  const requestingAddress = subjectAddress ?? bodyAddress ?? null;
  if (!authenticated || !requestingAddress || !ownAddresses.has(requestingAddress) ||
      (subjectAddress && bodyAddress && subjectAddress !== bodyAddress)) {
    return { kind: 'suspicious-confirmation', requestingAddress };
  }
  return { kind: 'gmail-confirmation', code, link, requestingAddress };
}

export async function parseInbound(raw: string | Uint8Array | ArrayBuffer, now: Date, { ownAddresses }: { ownAddresses: string[] }) {
  const email = await PostalMime.parse(raw);
  const subject = email.subject ?? '';
  const plain = email.text?.trim() ?? '';
  // The formatter's depth limit applies after HTML parsing, so also bound the parser input.
  const html = email.html?.slice(0, MAX_HTML_CHARS) ?? '';
  const owners = new Set(ownAddresses.map((address) => address.trim().toLowerCase()));
  const from = email.from?.address?.toLowerCase() ?? '';
  const fromOwner = owners.has(from);
  const fromGmail = from === GMAIL_SENDER;
  const domain = from.slice(from.lastIndexOf('@') + 1);
  const authenticated = (fromOwner || fromGmail) && authenticatesFromDomain(email, domain);
  if (fromGmail) {
    const confirmation = gmailConfirmation(subject, plain, html, authenticated, owners);
    if (confirmation) return confirmation;
  }

  const text = plain || (html ? htmlToText(html).trim() : '');
  const date = email.date ? new Date(email.date) : now;
  const validDate = !Number.isNaN(date.getTime());
  const outerDate = validDate ? date : now;
  const outerHeader = email.headers.find(({ key }) => key === 'date')?.value;
  const offset = validDate && outerHeader && outerHeader.length <= MAX_INLINE_VALUE_CHARS
    ? dateOffset(outerHeader)
    : undefined;
  const forwarded = fromOwner && authenticated ? unwrapForward(subject, text, offset) : null;
  const messageId = email.messageId?.trim() || null;
  const dedupeKey = messageId ? `message-id:${messageId}` : `sha256:${createHash('sha256')
    .update(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw).digest('hex')}`;
  const forwardDedupeKey = forwarded?.date ? `forward:${createHash('sha256')
    .update(JSON.stringify([forwarded.address, forwarded.subject, forwarded.date.toISOString()])).digest('hex')}` : null;

  return {
    kind: 'mail' as const,
    mail: {
      messageId,
      dedupeKey,
      forwardDedupeKey,
      forwardedByOwner: !!forwarded,
      from: forwarded?.from ?? sender(email.from),
      subject: forwarded?.subject ?? subject,
      text: forwarded?.text ?? text,
      receivedAt: forwarded?.date && forwarded.date < outerDate ? forwarded.date : outerDate,
    },
  };
}
