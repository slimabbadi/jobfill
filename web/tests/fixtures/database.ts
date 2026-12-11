import { afterAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '@/lib/db/schema';

/** Share only the engine. Tests change constraints as well as rows, so rebuild both schemas. */
export function testDatabase(queries?: string[]) {
  const memory = new PGlite();
  const db = drizzle(memory, {
    schema,
    logger: queries && { logQuery: (query) => queries.push(query) },
  });
  beforeEach(async () => {
    await memory.exec('DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(db, { migrationsFolder: 'drizzle' });
    if (queries) queries.length = 0;
  });
  afterAll(() => memory.close());
  return db;
}
