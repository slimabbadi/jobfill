/**
 * The date rules under a real far-east clock, run as its own process by dates.test.ts because TIME_ZONE
 * is read once when the date helpers load. Here noon UTC is already the next day, the case a stored
 * value must not be mistaken for a date-only noon. Not a test file itself: it exits non-zero on failure.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '../../lib/db/schema';
import { dayMoment, dayOf } from '../../lib/dates';
import { addJob, getJob, updateJob } from '../../lib/jobs';

assert.equal(dayOf(new Date('2026-12-11T12:00:00Z')), '2026-12-12', 'the clock is far east');

const memory = new PGlite();
const db = drizzle(memory, { schema });
await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });

const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };
const now = new Date('2026-12-12T03:00:00Z');
// A Gmail message that arrived at exactly noon UTC belongs to the next day here.
const emailed = new Date('2026-12-11T12:00:00Z');
const id = (await addJob(db, { ...blank, company: 'Kake', appliedAt: emailed }, 'applied', now)).id;

let { job, events } = (await getJob(db, id))!;
assert.equal(job.appliedAt?.getTime(), emailed.getTime(), 'the email moment is kept as it is');
assert.equal(dayOf(job.appliedAt!), '2026-12-12');
assert.equal(events[0].at.getTime(), emailed.getTime());

// Saving the form's day for the same day changes nothing.
await updateJob(db, id, { ...blank, company: 'Kake', notes: 'Note', appliedAt: dayMoment('2026-12-12', now) });
({ job, events } = (await getJob(db, id))!);
assert.equal(job.appliedAt?.getTime(), emailed.getTime(), 'a same-day edit is a no-op');
assert.equal(events.find((event) => event.status === 'applied')!.at.getTime(), emailed.getTime());

// The moment MCP sends from its date input lands on that day here too.
await updateJob(db, id, { ...blank, company: 'Kake', appliedAt: dayMoment('2026-09-05', now) });
({ job } = (await getJob(db, id))!);
assert.equal(dayOf(job.appliedAt!), '2026-09-05');

await memory.close();
