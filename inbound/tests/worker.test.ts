import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_INBOUND_BYTES } from '../../web/lib/inbound/protocol';
import worker from '../src/index';

const env = { INBOUND_DOMAIN: 'in.example.com', APP_URL: 'https://app.example.com', INBOUND_SECRET: 'test-secret' };
const to = 'u-7f3k9q2m46t8wxyz@in.example.com';
const bytes = Uint8Array.from([70, 114, 111, 109, 58, 32, 228, 13, 10]);

function message(options: { to?: string; rawSize?: number } = {}) {
  return {
    to: options.to ?? to,
    rawSize: options.rawSize ?? bytes.length,
    raw: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 7));
        controller.enqueue(bytes.subarray(7));
        controller.close();
      },
    }),
    setReject: vi.fn(),
  } satisfies Parameters<typeof worker.email>[0];
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('forwarding Worker', () => {
  it('POSTs the exact bytes with the envelope recipient and a matching HMAC', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1796990400000);
    const fetchApp = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchApp);
    const mail = message();

    await worker.email(mail, env);

    expect(fetchApp).toHaveBeenCalledTimes(1);
    const [url, init] = fetchApp.mock.calls[0];
    expect(String(url)).toBe('https://app.example.com/api/inbound');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'message/rfc822',
        'x-inbound-recipient': to,
        'x-inbound-timestamp': '1796990400000',
        'x-inbound-signature': '470cb2d9de10c6c19d7ba70114a0b780346e59a65c021cb26d417e795ccd8bfa',
      },
      body: bytes.buffer,
    });
    expect(mail.setReject).not.toHaveBeenCalled();
    expect(mail.raw.locked).toBe(false);
  });

  it.each([
    { to: 'unknown@in.example.com' },
    { to: 'u-7f3k9q2m46t8wxyz@example.com' },
    { rawSize: MAX_INBOUND_BYTES + 1 },
    { rawSize: bytes.length - 1 },
  ])('rejects invalid addresses and oversized email before POSTing (%o)', async (options) => {
    const fetchApp = vi.fn();
    vi.stubGlobal('fetch', fetchApp);
    const mail = message(options);

    await worker.email(mail, env);

    expect(mail.setReject).toHaveBeenCalledOnce();
    expect(fetchApp).not.toHaveBeenCalled();
    expect(mail.raw.locked).toBe(false);
  });

  it('rejects the email when the app returns HTTP 4xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('untrusted response', { status: 404 })));
    const mail = message();
    await worker.email(mail, env);
    expect(mail.setReject).toHaveBeenCalledWith('Inbound app rejected the email');
  });

  it.each([302, 503])('throws for HTTP %s so the sender can retry', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    const mail = message();
    await expect(worker.email(mail, env)).rejects.toThrow(`HTTP ${status}`);
    expect(mail.setReject).not.toHaveBeenCalled();
  });

  it('lets a network error reach Cloudflare', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));
    const mail = message();
    await expect(worker.email(mail, env)).rejects.toThrow('Network unavailable');
    expect(mail.setReject).not.toHaveBeenCalled();
  });
});
