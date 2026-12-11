// Shared by the Node app and the Cloudflare Worker.
export const MAX_INBOUND_BYTES = 5 * 1024 * 1024;
export const INBOUND_HEADERS = {
  recipient: 'x-inbound-recipient',
  timestamp: 'x-inbound-timestamp',
  signature: 'x-inbound-signature',
};

// Lowercase Crockford base32 with 0 and 1 omitted as well.
export const TOKEN_ALPHABET = '23456789abcdefghjkmnpqrstvwxyz';
export const TOKEN_LENGTH = 16;
const TOKEN = new RegExp(`^[${TOKEN_ALPHABET}]{${TOKEN_LENGTH}}$`);

export function isInboundToken(token: string): boolean {
  return token.length === TOKEN_LENGTH && TOKEN.test(token);
}

export function parseInboundRecipient(recipient: string, domain: string): string | null {
  const [local, recipientDomain, extra] = recipient.split('@');
  if (!domain || extra !== undefined || recipientDomain?.toLowerCase() !== domain.toLowerCase() || !local.startsWith('u-')) {
    return null;
  }
  const token = local.slice(2);
  return isInboundToken(token) ? token : null;
}

export function signedPrefix(timestamp: string, recipient: string): string {
  return `${timestamp}.${recipient}.`;
}
