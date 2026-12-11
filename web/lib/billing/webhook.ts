import { createHmac, timingSafeEqual } from 'node:crypto';

/** Paddle's SDKs default to 5 seconds; we allow 5 minutes so clock drift and slow deploys don't drop real payments. */
export const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

export type SignatureResult =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'malformed' | 'expired' | 'mismatch' };

/** `ts=1671552777;h1=<hex>`. During secret rotation Paddle sends several `h1` values; any one may match. */
function parseHeader(header: string): { ts: number; signatures: Buffer[] } | null {
  let ts: number | null = null;
  const signatures: Buffer[] = [];
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === 'ts' && /^\d{1,12}$/.test(value)) ts = Number(value);
    else if (key === 'h1' && /^[0-9a-fA-F]{64}$/.test(value)) signatures.push(Buffer.from(value, 'hex'));
  }
  return ts === null || signatures.length === 0 ? null : { ts, signatures };
}

/**
 * Checks a `Paddle-Signature` header against the exact bytes Paddle sent. `rawBody` must be the unparsed
 * request text: re-serialising parsed JSON changes whitespace and breaks the match.
 */
export function verifySignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string,
  now: Date,
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
): SignatureResult {
  if (!header) return { ok: false, reason: 'missing' };
  const parsed = parseHeader(header);
  if (!parsed) return { ok: false, reason: 'malformed' };
  // Either direction: a timestamp far in the future is as suspect as a stale one.
  if (Math.abs(now.getTime() / 1000 - parsed.ts) > toleranceSeconds) return { ok: false, reason: 'expired' };
  const expected = createHmac('sha256', secret).update(`${parsed.ts}:${rawBody}`).digest();
  // Check every candidate rather than stopping at the first hit, so timing doesn't reveal which one matched.
  let matched = false;
  for (const signature of parsed.signatures) {
    if (timingSafeEqual(signature, expected)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, reason: 'mismatch' };
}
