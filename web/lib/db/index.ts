import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import * as schema from './schema';

/** What the data functions need; tests pass an in-memory database of the same type. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

// Survives hot reloads, which would otherwise open a new pool each time.
const shared = globalThis as { jobfillPool?: Pool };
const pool = (shared.jobfillPool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 5 }));

export const db: Db = drizzle(pool, { schema });
