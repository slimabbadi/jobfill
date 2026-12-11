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

export function parseInboundRecipient(recipient: string, domain: string): string | null {
  const [local, recipientDomain, extra] = recipient.toLowerCase().split('@');
  if (!domain || extra !== undefined || recipientDomain !== domain.toLowerCase() || !local.startsWith('u-')) {
    return null;
  }
  const token = local.slice(2);
  return token.length === TOKEN_LENGTH && TOKEN.test(token) ? token : null;
}

export function signedPrefix(timestamp: string, recipient: string): string {
  return `${timestamp}.${recipient}.`;
}
