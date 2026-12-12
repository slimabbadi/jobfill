/**
 * Applies the SQL migrations in web/drizzle. Production runs the bundled copy (dist/migrate.mjs)
 * with plain `node`, so the image needs no drizzle-kit; `pnpm db:migrate` runs this file with tsx.
 * It writes to the same drizzle.__drizzle_migrations table drizzle-kit does.
 */
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error('DATABASE_URL is not set. See web/README.md.');
  process.exit(1);
}

const client = new Client({ connectionString: url });
try {
  await client.connect();
  await migrate(drizzle(client), { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  console.log('Migrations applied.');
} catch (error) {
  console.error('Migration failed:', error);
  process.exitCode = 1;
} finally {
  await client.end().catch((error) => console.error('Could not close the database connection:', error));
}
