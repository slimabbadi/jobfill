/**
 * A real stdio MCP server for the smoke test: in-memory Postgres, one seeded job, and the same
 * server factory the shipped entry point uses. It must never write anything but protocol to stdout.
 */
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as schema from '../../lib/db/schema';
import { addJob } from '../../lib/jobs';
import { createJobfillMcpServer } from '../../mcp/server';

const memory = new PGlite();
const db = drizzle(memory, { schema });
await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
await addJob(
  db,
  {
    company: 'Stdio Smoke',
    title: 'Engineer',
    location: 'Berlin',
    url: 'https://stdio-smoke.test/jobs/1',
    notes: '',
    appliedAt: new Date('2026-09-05T12:00:00Z'),
  },
  'applied',
);

const server = createJobfillMcpServer({ db });
const transport = new StdioServerTransport();

let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await server.close().catch((error) => console.error('Could not close the MCP server:', error));
  await memory.close().catch((error) => console.error('Could not close the in-memory database:', error));
  process.exit(0);
}

const stopFailed = (error: unknown) => {
  console.error('MCP fixture could not stop cleanly:', error);
  process.exit(1);
};
transport.onclose = () => { stop().catch(stopFailed); };
process.once('SIGINT', () => { stop().catch(stopFailed); });
process.once('SIGTERM', () => { stop().catch(stopFailed); });

await server.connect(transport);
