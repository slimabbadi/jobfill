import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Sorted } from '@/lib/classify';
import type { Db } from '@/lib/db';
import * as schema from '@/lib/db/schema';
import { acceptEmail, ingestEmail, matchJob, pendingEmails } from '@/lib/emails';
import { gmailMessage, readGmail } from '@/lib/gmail';
import { addJob, backupJobs, deleteJob, getJob, importJobs, jobInput, listJobs, setStatus } from '@/lib/jobs';

let db: Db;
beforeEach(async () => {
  const memory = drizzle(new PGlite(), { schema });
  await migrate(memory, { migrationsFolder: 'drizzle' });
  db = memory;
});

const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };
const add = async (company: string, title = 'Developer', status: 'applied' | 'saved' = 'applied') =>
  (await addJob(db, { ...blank, company, title }, status)).id;
const email = { id: 'm1', from: 'jobs@acme.de', subject: 'Ihre Bewerbung', text: 'Leider...', receivedAt: new Date('2026-12-01') };
const sorts = (s: Partial<Sorted>) => async (): Promise<Sorted> => ({ kind: 'rejected', confidence: 0.9, company: 'Acme', role: '', ...s });

describe('jobs', () => {
  it('does not add the same posting twice', async () => {
    const first = await addJob(db, { ...blank, company: 'A', url: 'https://x.io/jobs/1' }, 'saved');
    const second = await addJob(db, { ...blank, company: 'B', url: 'https://www.x.io/jobs/1/apply' }, 'saved');
    expect(second).toEqual({ id: first.id, existed: true });
  });

  it('records the date sent once, and clears it when moved back', async () => {
    const id = await add('Acme', 'Dev', 'saved');
    await setStatus(db, id, 'applied', new Date('2026-12-01'));
    await setStatus(db, id, 'interviewing', new Date('2026-12-05'));
    expect((await getJob(db, id))!.job.appliedAt).toEqual(new Date('2026-12-01'));
    await setStatus(db, id, 'saved');
    expect((await getJob(db, id))!.job.appliedAt).toBeNull();
  });

  it('refuses links that are not web pages', () => {
    expect(jobInput.safeParse({ ...blank, url: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('imports a backup once, and does not revive deleted jobs', async () => {
    const backup = backupJobs.parse([
      { id: 'b1', company: 'Acme', title: 'Dev', status: 'applied', appliedAt: 1, createdAt: 1, updatedAt: 1, history: [{ status: 'applied', at: 1 }] },
    ]);
    expect(await importJobs(db, backup)).toEqual({ added: 1, skipped: 0 });
    await deleteJob(db, 'b1');
    expect(await importJobs(db, backup)).toEqual({ added: 0, skipped: 1 });
    expect(await listJobs(db)).toEqual([]);
  });
});

describe('matching an email to a job', () => {
  it('ignores the legal form of a company', async () => {
    const id = await add('Acme GmbH');
    expect(matchJob(await listJobs(db), { company: 'ACME', role: '' })?.id).toBe(id);
  });

  it('uses the role to choose between two jobs at one company', async () => {
    await add('Acme', 'Data Analyst');
    const id = await add('Acme', 'Frontend Developer');
    const list = await listJobs(db);
    expect(matchJob(list, { company: 'Acme', role: 'Frontend Developer' })?.id).toBe(id);
    expect(matchJob(list, { company: 'Acme', role: '' })).toBeNull();
  });

  it('does not match part of another word', async () => {
    await add('Meta');
    expect(matchJob(await listJobs(db), { company: 'Metabolic', role: '' })).toBeNull();
  });
});

describe('incoming email', () => {
  it('waits for the user before changing a status', async () => {
    const id = await add('Acme');
    expect(await ingestEmail(db, email, sorts({}))).toBe('needs_review');
    expect((await getJob(db, id))!.job.status).toBe('applied');
    await acceptEmail(db, 'm1', id, 'rejected');
    const after = (await getJob(db, id))!;
    expect(after.job.status).toBe('rejected');
    expect(after.emails).toHaveLength(1);
    expect(await pendingEmails(db)).toEqual([]);
  });

  it('is sorted and stored once even if delivered twice', async () => {
    const sort = vi.fn(sorts({}));
    await ingestEmail(db, email, sort);
    expect(await ingestEmail(db, email, sort)).toBe('duplicate');
    expect(sort).toHaveBeenCalledOnce();
  });

  it('remembers only the id of an email that is not about a job', async () => {
    const sort = vi.fn(sorts({ kind: 'not_a_job_email' }));
    expect(await ingestEmail(db, email, sort)).toBe('not_a_job_email');
    expect(await ingestEmail(db, email, sort)).toBe('duplicate');
    expect(sort).toHaveBeenCalledOnce();
    expect(await db.select().from(schema.emails)).toMatchObject([{ id: 'm1', from: '', subject: '', excerpt: '', state: 'ignored' }]);
  });

  it('files a receipt quietly when the job is already marked as applied', async () => {
    await add('Acme');
    expect(await ingestEmail(db, email, sorts({ kind: 'received' }))).toBe('linked');
  });

  it('stores nothing when sorting fails, so it can be sent again', async () => {
    await expect(ingestEmail(db, email, async () => { throw new Error('down'); })).rejects.toThrow('down');
    expect(await ingestEmail(db, email, sorts({}))).toBe('needs_review');
  });

  it('waits unsorted when there is no AI', async () => {
    await ingestEmail(db, email, async () => null);
    expect((await pendingEmails(db))[0]).toMatchObject({ kind: 'unsorted', jobId: null });
  });
});

describe('reading a Gmail message', () => {
  const b64 = (s: string, encoding: BufferEncoding = 'utf8') => Buffer.from(s, encoding).toString('base64url');
  const read = (payload: object) => readGmail(gmailMessage.parse({ id: 'm1', internalDate: '1780000000000', payload }));

  it('prefers the plain text and leaves attachments out', () => {
    const got = read({
      mimeType: 'multipart/mixed',
      headers: [{ name: 'From', value: 'jobs@acme.de' }, { name: 'Subject', value: 'Ihre Bewerbung' }],
      parts: [
        { mimeType: 'multipart/alternative', parts: [
          { mimeType: 'text/plain', body: { data: b64('Für Sie') } },
          { mimeType: 'text/html', body: { data: b64('<p>HTML</p>') } },
        ] },
        { mimeType: 'text/plain', filename: 'cv.txt', body: { data: b64('attachment') } },
      ],
    });
    expect(got).toEqual({ id: 'm1', from: 'jobs@acme.de', subject: 'Ihre Bewerbung', text: 'Für Sie', receivedAt: new Date(1780000000000) });
  });

  it('reads emails that only have HTML', () => {
    const html = '<style>p{color:red}</style><p>F&uuml;r &amp;#8364;</p><p>Gr&#252;&szlig;e</p>';
    expect(read({ mimeType: 'text/html', body: { data: b64(html) } }).text.replace(/\s+/g, ' ').trim()).toBe('Für &#8364; Grüße');
  });

  it('reads older encodings', () => {
    const headers = [{ name: 'Content-Type', value: 'text/plain; charset="iso-8859-1"' }];
    expect(read({ mimeType: 'text/plain', headers, body: { data: b64('für', 'latin1') } }).text).toBe('für');
  });
});
