import { getEventListeners, EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const pg = vi.hoisted(() => ({
  clients: [] as EventEmitter[],
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
}));

vi.mock('pg', () => ({
  Client: class extends EventEmitter {
    connect = pg.connect;
    query = pg.query;
    end = pg.end;

    constructor() {
      super();
      pg.clients.push(this);
    }
  },
}));
vi.mock('@/lib/auth', () => ({ requireOwner: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  pg.clients.length = 0;
  pg.connect.mockReset().mockResolvedValue(undefined);
  pg.query.mockReset().mockResolvedValue(undefined);
  pg.end.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // The route stores the connection on globalThis to survive development hot reloads.
  Reflect.deleteProperty(globalThis, 'jobfillListening');
  Reflect.deleteProperty(globalThis, 'jobfillListeners');
});

it('shares the notification connection and cleans up request abort handlers and timers', async () => {
  const { GET } = await import('@/app/api/events/route');
  const abort = new AbortController();
  const first = new Request('https://example.com/api/events', { signal: abort.signal });
  const second = new Request('https://example.com/api/events');
  const [a, b] = await Promise.all([GET(first), GET(second)]);
  expect(pg.connect).toHaveBeenCalledTimes(1);

  await b.body?.cancel();
  expect(getEventListeners(second.signal, 'abort')).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(1);

  abort.abort();
  const reader = a.body?.getReader();
  await reader?.read();
  expect(await reader?.read()).toMatchObject({ done: true });
  expect(getEventListeners(first.signal, 'abort')).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds queued messages while delivering changes after a paused reader resumes', async () => {
  const { GET } = await import('@/app/api/events/route');
  const response = await GET(new Request('https://example.com/api/events'));
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Expected an event stream');

  try {
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(': connected\n\n');
    await vi.advanceTimersByTimeAsync(25_000 * 20);
    for (let i = 0; i < 10; i++) pg.clients[0]?.emit('notification');

    expect(decoder.decode((await reader.read()).value)).toBe(': ping\n\n');
    expect(decoder.decode((await reader.read()).value)).toBe('data: changed\n\n');
    pg.clients[0]?.emit('notification');
    expect(decoder.decode((await reader.read()).value)).toBe('data: changed\n\n');
  } finally {
    await reader.cancel();
  }
});

it('closes a failed LISTEN connection and reconnects on the next request', async () => {
  const { GET } = await import('@/app/api/events/route');
  pg.query.mockRejectedValueOnce(new Error('LISTEN failed'));
  const request = () => new Request('https://example.com/api/events');

  await expect(GET(request())).rejects.toThrow('LISTEN failed');
  expect(pg.end).toHaveBeenCalledTimes(1);
  const response = await GET(request());
  expect(pg.connect).toHaveBeenCalledTimes(2);
  await response.body?.cancel();
});
