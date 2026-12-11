import { randomInt } from 'node:crypto';
import { TOKEN_ALPHABET, TOKEN_LENGTH } from './protocol';

export { parseInboundRecipient } from './protocol';

export function generateAddressToken(): string {
  return Array.from({ length: TOKEN_LENGTH }, () => TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)]).join('');
}
