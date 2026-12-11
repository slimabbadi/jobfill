import { z } from 'zod';

interface Part {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: Part[];
}

const part: z.ZodType<Part> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    body: z.object({ data: z.string().optional() }).optional(),
    parts: z.array(part).optional(),
  }),
);

/** A message as Gmail's API returns it, with format=full. */
export const gmailMessage = z.object({
  id: z.string().min(1).max(200),
  internalDate: z.string().regex(/^\d+$/),
  payload: part,
});

const header = (p: Part, name: string) => p.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? '';

function decode(p: Part): string {
  const bytes = Buffer.from(p.body?.data ?? '', 'base64url');
  const charset = /charset="?([\w-]+)/i.exec(header(p, 'content-type'))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function bodies(p: Part, type: string): string[] {
  if (p.parts) return p.parts.flatMap((child) => bodies(child, type));
  return p.mimeType === type && !p.filename && p.body?.data ? [decode(p)] : [];
}

const NAMED: Record<string, string> = {
  nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
};

function entity(whole: string, code: string): string {
  if (!code.startsWith('#')) return NAMED[code] ?? whole;
  const point = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
  return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
}

function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->|<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[\da-f]+|\w+);/gi, entity);
}

export function readGmail(message: z.infer<typeof gmailMessage>) {
  const plain = bodies(message.payload, 'text/plain').join('\n').trim();
  return {
    id: message.id,
    from: header(message.payload, 'from'),
    subject: header(message.payload, 'subject'),
    text: plain || htmlToText(bodies(message.payload, 'text/html').join('\n')),
    receivedAt: new Date(Number(message.internalDate)),
  };
}
