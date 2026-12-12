import rule from '../../eslint-rules/no-job-hard-delete.mjs';
import { errors, tester } from './tester.mjs';

const IMPORT = "import { jobs, emails } from './db/schema';\n";
const NAMESPACE = "import * as schema from './db/schema';\n";
const table = (code, count = 1) => ({ code, errors: errors('table', count) });
const sql = (code, count = 1) => ({ code, errors: errors('sql', count) });

tester.run('no-job-hard-delete', rule, {
  valid: [
    // Other tables, and updates that tombstone.
    `${IMPORT}db.delete(emails)`,
    `${IMPORT}db.update(jobs).set({ deletedAt: new Date() })`,
    `${NAMESPACE}db.delete(schema.emails)`,
    // A `jobs` that is not the Drizzle table.
    'const jobs = new Map();\njobs.delete(1)',
    'const jobs = new Map();\ncache.delete(jobs)',
    'const jobs = [];\nregistry.delete(jobs)',
    "import { jobs } from './other';\ndb.delete(jobs)",
    `${NAMESPACE}const cache = new Map();\ncache.delete(schema.jobsView)`,
    // SQL that is not a hard delete of jobs.
    'db.execute(sql`select * from jobs`)',
    'db.execute(sql`update jobs set deleted_at = now()`)',
    'db.execute(sql`delete from jobs_archive`)',
    'db.execute(sql`delete from emails where job_id = 1`)',
    "db.execute('delete from emails')",
    // Strings that merely mention a delete, outside a database API.
    "const warning = 'delete from jobs';",
    "console.log('this would delete from jobs')",
    'const note = `we never delete from jobs`;',
    "throw new Error('truncate jobs is not allowed')",
  ],
  invalid: [
    table(`${IMPORT}db.delete(jobs)`),
    table(`${IMPORT}await tx.delete(jobs).where(eq(jobs.id, id))`),
    table(`import { jobs as j } from '../lib/db/schema';\ndb.delete(j)`),
    // Aliases of the table.
    table(`${IMPORT}const t = jobs;\ndb.delete(t)`),
    table(`${IMPORT}const a = jobs;\nconst b = a;\ndb.delete(b)`),
    // Namespace members and destructuring.
    table(`${NAMESPACE}db.delete(schema.jobs)`),
    table(`${NAMESPACE}db.delete(schema['jobs'])`),
    table(`${NAMESPACE}const t = schema.jobs;\ndb.delete(t)`),
    table(`${NAMESPACE}const { jobs: t } = schema;\ndb.delete(t)`),
    table(`${NAMESPACE}const s = schema;\ndb.delete(s.jobs)`),
    // Static SQL.
    sql('db.execute(sql`delete from jobs`)'),
    sql('db.execute(sql`DELETE FROM jobs WHERE id = ${id}`)'),
    sql('db.execute("delete from jobs")'),
    sql("db.execute('delete from jobs where id = 1')"),
    sql('db.execute(`delete from jobs`)'),
    sql("client.query('DELETE FROM jobs WHERE id = 1')"),
    sql('tx.run(sql`truncate table jobs`)'),
    sql('db.execute(sql`truncate jobs`)'),
    sql('await sql`delete from jobs`'),
    // Schema-qualified and quoted names.
    sql('db.execute(sql`delete from public.jobs`)'),
    sql('db.execute(sql`delete from "public"."jobs"`)'),
    sql('db.execute(sql`delete from "jobs"`)'),
    sql('db.execute("delete from public.jobs where true")'),
    sql('db.execute(sql`delete from only jobs`)'),
    // The table interpolated into the statement.
    sql(`${IMPORT}db.execute(sql\`delete from \${jobs}\`)`),
  ],
});
