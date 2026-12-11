import { Client } from 'pg';
import { requireOwner } from '@/lib/auth';
import { CHANNEL } from '@/lib/live';

export const dynamic = 'force-dynamic';

interface Listener {
  tell(): void;
  end(): void;
}
// One database connection for all open pages, kept across hot reloads.
const shared = globalThis as { jobfillListeners?: Set<Listener>; jobfillListening?: Promise<void> };
const listeners = (shared.jobfillListeners ??= new Set());

function listen(): Promise<void> {
  shared.jobfillListening ??= (async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    client.on('notification', () => listeners.forEach((l) => l.tell()));
    client.on('error', (error) => {
      console.error('Live updates lost the database connection:', error.message);
      shared.jobfillListening = undefined;
      void client.end().catch(() => undefined);
      // Open pages reconnect by themselves, which listens again.
      listeners.forEach((l) => l.end());
    });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL.changed}`);
  })().catch((error) => {
    shared.jobfillListening = undefined;
    throw error;
  });
  return shared.jobfillListening;
}

/** Tells open pages when the worker changed something, so they refresh. */
export async function GET(request: Request) {
  await requireOwner();
  await listen();
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      // Keeps proxies from closing a quiet connection.
      const ping = setInterval(() => send(': ping\n\n'), 25_000);
      const listener: Listener = {
        tell: () => send('data: changed\n\n'),
        end: () => {
          stop();
          controller.close();
        },
      };
      listeners.add(listener);
      stop = () => {
        clearInterval(ping);
        listeners.delete(listener);
      };
      request.signal.addEventListener('abort', listener.end);
    },
    cancel: () => stop(),
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' },
  });
}
