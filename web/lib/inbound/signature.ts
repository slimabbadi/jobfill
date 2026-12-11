import { createHmac, timingSafeEqual } from 'node:crypto';
import { signedPrefix } from './protocol';

export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function verifyInboundSignature({
  timestamp, recipient, signature, body, secret, now,
}: {
  timestamp: string;
  recipient: string;
  signature: string;
  body: Uint8Array;
  secret: string;
  now: Date;
}): boolean {
  const signedAt = Number(timestamp);
  const skew = Math.abs(now.getTime() - signedAt);
  if (!secret || !Number.isSafeInteger(signedAt) || String(signedAt) !== timestamp ||
      !Number.isFinite(skew) || skew > MAX_CLOCK_SKEW_MS ||
      signature.length !== 64 || !/^[\da-f]+$/.test(signature)) {
    return false;
  }
  const expected = createHmac('sha256', secret).update(signedPrefix(timestamp, recipient)).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}
