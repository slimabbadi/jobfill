import { createHmac, timingSafeEqual } from 'node:crypto';
import { parseInboundRecipient, signedPrefix } from './protocol';

export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function verifyInboundSignature({
  timestamp, recipient, domain, signature, body, secret, previousSecret, now,
}: {
  timestamp: string;
  recipient: string;
  domain: string;
  signature: string;
  body: Uint8Array;
  secret: string;
  previousSecret?: string;
  now: Date;
}): boolean {
  const signedAt = Number(timestamp);
  const skew = Math.abs(now.getTime() - signedAt);
  if (!secret || !parseInboundRecipient(recipient, domain) ||
      !Number.isSafeInteger(signedAt) || String(signedAt) !== timestamp ||
      !Number.isFinite(skew) || skew > MAX_CLOCK_SKEW_MS ||
      signature.length !== 64 || !/^[\da-f]+$/.test(signature)) {
    return false;
  }
  const received = Buffer.from(signature, 'hex');
  return [secret, previousSecret].some((key) => {
    if (!key) return false;
    const expected = createHmac('sha256', key).update(signedPrefix(timestamp, recipient)).update(body).digest();
    return timingSafeEqual(expected, received);
  });
}
