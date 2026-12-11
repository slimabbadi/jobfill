import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_INBOUND_BYTES } from '../../web/lib/inbound/protocol';
import worker from '../src/index';

const env = { INBOUND_DOMAIN: 'inbox.example.net', APP_URL: 'https://app.example.com', INBOUND_SECRET: 'test-secret' };
const to = 'u-7f3k9q2m46t8wxyz@inbox.example.net';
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
    const mail = message({ to: to.toUpperCase() });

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
        'x-inbound-signature': '71c38f466b6d9c9873b1972920170bdbabef77b2b4f051e4a19dae7bada97745',
      },
      body: bytes.buffer,
    });
    expect(mail.setReject).not.toHaveBeenCalled();
    expect(mail.raw.locked).toBe(false);
  });

  it.each([
    { to: 'unknown@inbox.example.net' },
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

  it('rejects the email when the app returns a permanent HTTP 4xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('untrusted response', { status: 422 })));
    const mail = message();
    await worker.email(mail, env);
    expect(mail.setReject).toHaveBeenCalledWith('Inbound app rejected the email');
  });

  it.each([302, 401, 403, 404, 408, 429, 500, 503])('throws for HTTP %s so the sender can retry', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    const mail = message();
    await expect(worker.email(mail, env)).rejects.toThrow(`HTTP ${status}`);
    expect(mail.setReject).not.toHaveBeenCalled();
  });

  it('retries an authentication rejection with the previous secret and the same bytes', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1796990400000);
    const fetchApp = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchApp);
    const mail = message();

    await worker.email(mail, { ...env, INBOUND_SECRET: 'new-key', INBOUND_PREVIOUS_SECRET: env.INBOUND_SECRET });

    expect(fetchApp).toHaveBeenCalledTimes(2);
    const first = fetchApp.mock.calls[0][1];
    const retry = fetchApp.mock.calls[1][1];
    expect(retry).toMatchObject({ body: bytes.buffer, headers: {
      'x-inbound-timestamp': '1796990400000',
      'x-inbound-signature': '71c38f466b6d9c9873b1972920170bdbabef77b2b4f051e4a19dae7bada97745',
    } });
    expect(first?.headers).not.toEqual(retry?.headers);
    expect(mail.setReject).not.toHaveBeenCalled();
  });

  it('lets a network error reach Cloudflare', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));
    const mail = message();
    await expect(worker.email(mail, env)).rejects.toThrow('Network unavailable');
    expect(mail.setReject).not.toHaveBeenCalled();
  });
});
