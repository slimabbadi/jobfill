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
  if (shared.jobfillListening) return shared.jobfillListening;
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  const ready = (async () => {
    await client.connect();
    await client.query(`LISTEN ${CHANNEL.changed}`);
  })();
  shared.jobfillListening = ready;
  const disconnect = () => {
    if (shared.jobfillListening !== ready) return;
    shared.jobfillListening = undefined;
    void client.end().catch((error) => console.error('Could not close the live updates connection:', error));
    // Open pages reconnect by themselves, which listens again.
    listeners.forEach((l) => l.end());
  };
  client.on('notification', () => listeners.forEach((l) => l.tell()));
  client.on('error', (error) => {
    console.error('Live updates lost the database connection:', error.message);
    disconnect();
  });
  void ready.catch(disconnect);
  return ready;
}

/** Tells open pages when the worker changed something, so they refresh. */
export async function GET(request: Request) {
  await requireOwner();
  await listen();
  const encoder = new TextEncoder();
  let stop = () => {};
  let pendingChange = false;
  const sendChange = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (pendingChange && (controller.desiredSize ?? 0) > 0) {
      pendingChange = false;
      controller.enqueue(encoder.encode('data: changed\n\n'));
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Keeps proxies from closing a quiet connection.
      const ping = setInterval(() => {
        if ((controller.desiredSize ?? 0) > 0) controller.enqueue(encoder.encode(': ping\n\n'));
      }, 25_000);
      const listener: Listener = {
        tell() {
          pendingChange = true;
          sendChange(controller);
        },
        end: () => {
          stop();
          controller.close();
        },
      };
      listeners.add(listener);
      stop = () => {
        clearInterval(ping);
        listeners.delete(listener);
        request.signal.removeEventListener('abort', listener.end);
      };
      if (request.signal.aborted) {
        listener.end();
      } else {
        request.signal.addEventListener('abort', listener.end);
        controller.enqueue(encoder.encode(': connected\n\n'));
      }
    },
    pull: sendChange,
    cancel: () => stop(),
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' },
  });
}
