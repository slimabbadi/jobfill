import { sql } from 'drizzle-orm';
import type { Db } from './db';

/** Postgres channels between the web app and the worker. */
export const CHANNEL = {
  /** The web app asks the worker to check Gmail now. */
  sync: 'jobfill_sync',
  /** The worker tells open pages that something changed. */
  changed: 'jobfill_changed',
} as const;

export async function notify(db: Db, channel: (typeof CHANNEL)[keyof typeof CHANNEL]): Promise<void> {
  await db.execute(sql`select pg_notify(${channel}, '')`);
}
