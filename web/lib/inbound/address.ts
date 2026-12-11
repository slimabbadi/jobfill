import { randomInt, timingSafeEqual } from 'node:crypto';
import { isInboundToken, TOKEN_ALPHABET, TOKEN_LENGTH } from './protocol';

export { parseInboundRecipient } from './protocol';

export function generateAddressToken(): string {
  return Array.from({ length: TOKEN_LENGTH }, () => TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)]).join('');
}

export function matchesAddressToken(candidate: string, stored: string): boolean {
  return isInboundToken(candidate) && isInboundToken(stored) &&
    timingSafeEqual(Buffer.from(candidate, 'ascii'), Buffer.from(stored, 'ascii'));
}
