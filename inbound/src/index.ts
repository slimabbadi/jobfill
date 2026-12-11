import { INBOUND_HEADERS, MAX_INBOUND_BYTES, parseInboundRecipient, signedPrefix } from '../../web/lib/inbound/protocol';

interface Env {
  APP_URL: string;
  INBOUND_DOMAIN: string;
  INBOUND_SECRET: string;
}

type Message = Pick<ForwardableEmailMessage, 'to' | 'rawSize' | 'raw' | 'setReject'>;

async function readRaw(message: Message): Promise<ArrayBuffer | null> {
  const bytes = new Uint8Array(message.rawSize);
  const reader = message.raw.getReader();
  let offset = 0;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if (offset + chunk.value.byteLength > bytes.length) {
        await reader.cancel();
        return null;
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== bytes.length) throw new Error('Incomplete inbound email');
  return bytes.buffer;
}

async function sign(secret: string, timestamp: string, recipient: string, body: ArrayBuffer): Promise<string> {
  const encoder = new TextEncoder();
  const prefix = encoder.encode(signedPrefix(timestamp, recipient));
  const payload = new Uint8Array(prefix.length + body.byteLength);
  payload.set(prefix);
  payload.set(new Uint8Array(body), prefix.length);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, payload);
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export default {
  async email(message: Message, env: Env): Promise<void> {
    if (!env.INBOUND_DOMAIN || !env.INBOUND_SECRET) throw new Error('Incomplete inbound Worker configuration');
    const url = new URL('/api/inbound', env.APP_URL);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Expected an HTTPS app origin');

    if (!parseInboundRecipient(message.to, env.INBOUND_DOMAIN)) {
      message.setReject('Invalid forwarding address');
      return;
    }
    if (message.rawSize > MAX_INBOUND_BYTES) {
      message.setReject('Email exceeds 5 MiB');
      return;
    }
    const body = await readRaw(message);
    if (!body) {
      message.setReject('Email exceeds its reported size');
      return;
    }

    const timestamp = String(Date.now());
    const signature = await sign(env.INBOUND_SECRET, timestamp, message.to, body);
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'message/rfc822',
        [INBOUND_HEADERS.recipient]: message.to,
        [INBOUND_HEADERS.timestamp]: timestamp,
        [INBOUND_HEADERS.signature]: signature,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (response.ok) return;
    if (response.status >= 400 && response.status < 500) {
      message.setReject('Inbound app rejected the email');
      return;
    }
    throw new Error(`Inbound app returned HTTP ${response.status}`);
  },
} satisfies ExportedHandler<Env>;
