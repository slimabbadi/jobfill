import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DrizzleQueryError, eq } from 'drizzle-orm';
import { Client, type ClientOptions } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { testDatabase } from './fixtures/database';
import { addJob, updateJob } from '@/lib/jobs';
import type { Db } from '@/lib/db';
import { dayOf } from '@/lib/dates';
import * as schema from '@/lib/db/schema';
import { errorLabel } from '@/lib/mcp/errors';
import { createJobfillMcpServer } from '@/mcp/server';
import { confirmWithOwner } from '@/mcp/confirm';

// The protocol, the tools, the validation and the writes are real; only Postgres is in memory.
const queries: string[] = [];
const db = testDatabase(queries);
const blank = { company: '', title: '', location: '', url: '', notes: '', appliedAt: null };
const DAY = 86_400_000;
const closers: (() => Promise<void>)[] = [];
let client: Client;
let prompts: string[] = [];
let answer: ElicitResult = { action: 'accept', content: { confirm: true } };
let duringPrompt: (() => Promise<void>) | undefined;
/** Tests that need a prompt to stay open set a promise the answer waits on. */
let promptGate: Promise<void> | undefined;

async function serve(
  server: ReturnType<typeof createJobfillMcpServer>,
  capabilities: ClientOptions['capabilities'] = { elicitation: {} },
  canPrompt = true,
): Promise<Client> {
  const connected = new Client({ name: 'jobfill-mcp-test', version: '1.0.0' }, { capabilities });
  if (canPrompt) {
    connected.setRequestHandler(ElicitRequestSchema, async (request) => {
      prompts.push(request.params.message);
      // Lets a test play the owner editing the job while the prompt is open.
      await duringPrompt?.();
      if (promptGate) await promptGate;
      return answer;
    });
  }
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await connected.connect(clientTransport);
  closers.push(async () => {
    await connected.close().catch((error) => console.error('Could not close the MCP client:', error));
    await server.close().catch((error) => console.error('Could not close the MCP server:', error));
  });
  return connected;
}

async function open(
  elicitation = true,
  options: { confirmationTimeoutMs?: number } = {},
): Promise<Client> {
  const server = createJobfillMcpServer({ db, ...options });
  return serve(server, elicitation ? { elicitation: {} } : {}, elicitation);
}

async function call(name: string, args: Record<string, unknown> = {}, using = client) {
  const response = await using.callTool({ name, arguments: args });
  const blocks = (response.content ?? []) as { type: string; text?: string }[];
  return {
    response,
    data: response.structuredContent as Record<string, any> | undefined,
    text: blocks.flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : [])).join('\n'),
  };
}

const jobCount = async () => (await db.select({ id: schema.jobs.id }).from(schema.jobs)).length;

beforeEach(async () => {
  prompts = [];
  answer = { action: 'accept', content: { confirm: true } };
  duringPrompt = undefined;
  promptGate = undefined;
  client = await open();
});

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

describe('what the Jobfill MCP server exposes', () => {
  it('offers only the five job tools, with no confirmation or SQL argument', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'add_job',
      'delete_job',
      'edit_job',
      'get_job',
      'search_jobs',
    ]);
    for (const tool of tools) {
      const properties = Object.keys(tool.inputSchema.properties ?? {});
      expect(properties).not.toContain('confirm');
      expect(properties).not.toContain('confirmed');
      expect(properties).not.toContain('sql');
    }
    expect(tools.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name).sort()).toEqual([
      'get_job',
      'search_jobs',
    ]);
  });

  it('does not prompt once the request has been cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await confirmWithOwner(createJobfillMcpServer({ db }), 'Write?', 1_000, controller.signal);
    expect(result).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(prompts).toHaveLength(0);
  });
});

describe('confirmation safety', () => {
  it('fails closed when the confirmation times out', async () => {
    const slow = await open(true, { confirmationTimeoutMs: 50 });
    promptGate = new Promise<void>(() => {});
    const result = await call('add_job', { company: 'Acme', title: 'Developer' }, slow);
    promptGate = undefined;
    expect(result.data?.error.code).toBe('timeout');
    expect(prompts).toHaveLength(1);
    expect(await jobCount()).toBe(0);
  });

  it('fails closed when the request is aborted while the prompt is open', async () => {
    let release!: () => void;
    promptGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new AbortController();
    const inflight = client.callTool(
      { name: 'add_job', arguments: { company: 'Acme', title: 'Developer' } },
      undefined,
      { signal: controller.signal },
    );
    try {
      await vi.waitFor(() => expect(prompts).toHaveLength(1));
      controller.abort();
      await expect(inflight).rejects.toThrow();
    } finally {
      release();
      promptGate = undefined;
      // eslint-disable-next-line jobfill/no-swallowed-rejection -- the abort above asserts this rejection; here we only wait for it to settle
      await inflight.catch(() => {});
    }
    expect(await jobCount()).toBe(0);
  });

  it('fails closed when the client only advertises URL elicitation', async () => {
    const urlOnly = await serve(createJobfillMcpServer({ db }), { elicitation: { url: {} } }, false);
    const result = await call('add_job', { company: 'Acme', title: 'Developer' }, urlOnly);
    expect(result.data?.error.code).toBe('unsupported');
    expect(prompts).toHaveLength(0);
    expect(await jobCount()).toBe(0);
  });
});

describe('what the owner is asked to confirm', () => {
  it('shows long notes whole and keeps job text delimited inside the prompt', async () => {
    const notes = `${'Follow up with the hiring manager. '.repeat(40)}TAIL-MARKER\nStatus: applied`;
    const { data } = await call('add_job', { company: 'Acme\nRole: forged', title: 'Developer', notes });

    expect(data?.job.notes).toBe(notes);
    expect(prompts[0]).toContain('TAIL-MARKER');
    expect(prompts[0]).toContain(JSON.stringify(notes));
    expect(prompts[0]).toContain('Company: "Acme\\nRole: forged"');
    expect(prompts[0].split('\n')).not.toContain('Role: forged');
  });

  it('shows the exact new notes in an edit instead of a clipped version', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme', title: 'Developer' }, 'saved')).id;
    const job = (await call('get_job', { id })).data!.job;
    const notes = `${'x'.repeat(5_000)}TAIL-MARKER`;

    await call('edit_job', { id, expectedRevision: job.revision, notes });
    expect(prompts[0]).toContain('TAIL-MARKER');
    expect(prompts[0]).toContain(JSON.stringify(notes));
  });

  it('shows the same day it stores for a sent job with no date', async () => {
    const { data } = await call('add_job', { company: 'Acme', title: 'Developer', status: 'applied' });
    const shown = /^Date sent: (\d{4}-\d{2}-\d{2})$/m.exec(prompts[0])?.[1];
    expect(shown).toBe(dayOf(new Date()));

    const [row] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, data!.job.id));
    expect(dayOf(row.appliedAt!)).toBe(shown);
  });
});

describe('failure reporting', () => {
  it('labels an error by class and SQLSTATE, never by its message', () => {
    const error = Object.assign(
      new Error('connection to server at "db.internal" failed: password authentication failed for user "jobfill"'),
      { name: 'PostgresError', code: '28P01' },
    );
    const label = errorLabel(error);
    expect(label).toBe('PostgresError (28P01)');
    expect(label).not.toContain('password');
    expect(label).not.toContain('db.internal');
    expect(errorLabel(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' }))).toBe(
      'Error (ECONNREFUSED)',
    );
  });

  it('logs a failed tool without its query, parameters or credentials', async () => {
    const logged: unknown[][] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    try {
      const failure = new DrizzleQueryError(
        'select "jobs"."notes" from "jobs" where "jobs"."id" = $1',
        ['hunter2-secret'],
        Object.assign(new Error('password authentication failed for user "jobfill"'), {
          name: 'PostgresError',
          code: '28P01',
        }),
      );
      const broken = {
        select: () => {
          throw failure;
        },
      } as unknown as Db;
      const connected = await serve(createJobfillMcpServer({ db: broken }));

      const result = await call('search_jobs', {}, connected);
      expect(result.response.isError).toBe(true);
      expect(result.data?.error).toMatchObject({
        code: 'failed',
        message: 'The request could not be completed, so nothing was changed.',
      });

      const text = logged.flat().map(String).join(' ');
      expect(text).toContain('DrizzleQueryError');
      expect(text).toContain('28P01');
      for (const secret of ['hunter2-secret', 'select', 'password', 'notes']) {
        expect(text).not.toContain(secret);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe('reading jobs', () => {
  it('searches company, role and location, filters by status and bounds the page', async () => {
    for (let index = 1; index <= 3; index++) {
      await addJob(db, { ...blank, company: `Bulk ${index}`, title: 'Engineer', location: 'Berlin' }, 'saved');
    }
    await addJob(db, { ...blank, company: 'Other', title: 'Designer', location: 'Munich' }, 'applied');

    const byPlace = await call('search_jobs', { query: 'berlin' });
    expect(byPlace.data?.jobs).toHaveLength(3);
    expect(byPlace.data?.jobs[0]).not.toHaveProperty('notes');

    const applied = await call('search_jobs', { status: 'applied' });
    expect(applied.data?.jobs.map((job: { company: string }) => job.company)).toEqual(['Other']);

    const page = await call('search_jobs', { query: 'bulk', limit: 2 });
    expect(page.data).toMatchObject({ limit: 2, hasMore: true });
    expect(page.data?.jobs).toHaveLength(2);

    // LIKE wildcards the owner typed are text, not a request for the whole board.
    const wildcard = await call('search_jobs', { query: '%' });
    expect(wildcard.data?.jobs).toHaveLength(0);
  });

  it('reads one job with history and validation, and never returns Gmail content', async () => {
    const now = new Date();
    await db.insert(schema.jobs).values({
      id: 'future',
      company: 'Acme',
      title: '',
      location: '',
      url: 'https://acme.test/jobs/1',
      urlKey: 'acme.test/jobs/1',
      source: '',
      status: 'applied',
      notes: 'Call back Friday',
      appliedAt: new Date(Date.now() + 10 * DAY),
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.statusEvents).values({
      id: 'event-1',
      jobId: 'future',
      status: 'applied',
      at: new Date(Date.now() - 5 * DAY),
    });
    await db.insert(schema.jobs).values({
      id: 'twin',
      company: 'Acme',
      title: '',
      location: '',
      url: 'https://acme.test/jobs/1/apply',
      urlKey: 'acme.test/jobs/1',
      source: '',
      status: 'saved',
      notes: '',
      appliedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.emails).values({
      id: 'mail-1',
      from: 'hr@acme.test',
      subject: 'SECRET GMAIL SUBJECT',
      excerpt: 'SECRET GMAIL EXCERPT',
      receivedAt: now,
      kind: 'received',
      phrase: '',
      state: 'accepted',
      jobId: 'future',
    });

    const { data, text } = await call('get_job', { id: 'future' });
    expect(data?.job).toMatchObject({ id: 'future', notes: 'Call back Friday', revision: expect.any(Number) });
    const codes = data?.job.issues.map((issue: { code: string }) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'missing_title',
        'future_applied_date',
        'applied_date_mismatch',
        'duplicate_candidate',
      ]),
    );
    expect(data?.job.duplicateCandidates).toEqual([expect.objectContaining({ id: 'twin', matches: 'link' })]);
    expect(text).not.toContain('SECRET GMAIL');
  });

  it('says a job is not on the board instead of pretending to read one', async () => {
    const result = await call('get_job', { id: 'missing' });
    expect(result.response.isError).toBe(true);
    expect(result.data?.error.code).toBe('not_found');
  });

  it('caps duplicate candidates and reads no column beyond the ones it returns', async () => {
    const now = new Date();
    for (let index = 0; index < 7; index++) {
      await db.insert(schema.jobs).values({
        id: `twin-${index}`,
        company: `Acme ${index}`,
        title: 'Developer',
        location: '',
        url: 'https://acme.test/jobs/1',
        urlKey: 'acme.test/jobs/1',
        source: '',
        status: 'saved',
        notes: `private note ${index}`,
        appliedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    const candidates = (await call('get_job', { id: 'twin-0' })).data!.job.duplicateCandidates;
    expect(candidates).toHaveLength(5);
    expect(Object.keys(candidates[0]).sort()).toEqual(['company', 'id', 'matches', 'title']);

    // The duplicate read is a bounded, narrow query: no page wide enough to scan the board and no
    // notes or mail columns fetched just to throw them away.
    const duplicateRead = queries.find((query) => query.includes('"url_key"') && /\blimit\b/i.test(query));
    expect(duplicateRead).toBeDefined();
    expect(duplicateRead).toContain('select "id", "company", "title", "url_key" from "jobs"');
    expect(duplicateRead).toMatch(/limit \$\d+/i);
    expect(duplicateRead).not.toContain('"notes"');
  });
});

describe('adding jobs', () => {
  it('adds after an explicit owner confirmation and reads the job back', async () => {
    const { data } = await call('add_job', {
      company: 'Acme',
      title: 'Developer',
      location: 'Berlin',
      url: 'https://acme.test/jobs/1',
      notes: 'Referral',
      appliedOn: '2026-09-05',
      status: 'applied',
    });

    expect(data?.job).toMatchObject({
      company: 'Acme',
      title: 'Developer',
      location: 'Berlin',
      status: 'applied',
      appliedOn: '2026-09-05',
      notes: 'Referral',
    });
    expect(data?.job.history).toEqual([
      { status: 'applied', on: '2026-09-05', at: expect.any(String) },
    ]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Add this job to Jobfill?');
    expect(prompts[0]).toContain('Acme');
    expect(prompts[0]).toContain('2026-09-05');

    const [row] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, data!.job.id));
    expect(dayOf(row.appliedAt!)).toBe('2026-09-05');

    const readback = await call('get_job', { id: data!.job.id });
    expect(readback.data?.job).toMatchObject({ company: 'Acme', revision: data!.job.revision });
  });

  it('writes nothing when the owner declines or cancels', async () => {
    answer = { action: 'decline' };
    const declined = await call('add_job', { company: 'Acme', title: 'Developer' });
    expect(declined.data?.error.code).toBe('declined');

    answer = { action: 'cancel' };
    const cancelled = await call('add_job', { company: 'Acme', title: 'Developer' });
    expect(cancelled.data?.error.code).toBe('cancelled');

    expect(await jobCount()).toBe(0);
  });

  it('requires an explicit yes rather than treating an accepted form as consent', async () => {
    answer = { action: 'accept', content: { confirm: false } };
    const result = await call('add_job', { company: 'Acme', title: 'Developer' });
    expect(result.data?.error.code).toBe('invalid');
    expect(await jobCount()).toBe(0);
  });

  it('fails closed without elicitation, even when the tool call claims to be confirmed', async () => {
    const bare = await open(false);
    const result = await call(
      'add_job',
      { company: 'Acme', title: 'Developer', confirmed: true, confirmedBy: 'the model' },
      bare,
    );
    expect(result.data?.error.code).toBe('unsupported');
    expect(prompts).toHaveLength(0);
    expect(await jobCount()).toBe(0);
  });

  it('records today when a sent job arrives without a date, and shows it before confirming', async () => {
    const today = dayOf(new Date());
    const { data } = await call('add_job', { company: 'Acme', title: 'Developer', status: 'applied' });
    expect(data?.job).toMatchObject({ status: 'applied', appliedOn: today });
    expect(prompts[0]).toContain(`Date sent: ${today}`);
    expect(data?.job.history).toEqual([{ status: 'applied', on: today, at: expect.any(String) }]);
  });

  it('rejects a link and a company and role duplicate before asking the owner', async () => {
    const first = await addJob(
      db,
      { ...blank, company: 'Acme', title: 'Developer', url: 'https://acme.test/jobs/1' },
      'saved',
    );
    const byLink = await call('add_job', {
      company: 'Other',
      title: 'Other',
      url: 'https://www.acme.test/jobs/1/apply',
    });
    expect(byLink.data?.error.code).toBe('duplicate');
    expect(byLink.data?.error.duplicateCandidates[0].id).toBe(first.id);

    const byRole = await call('add_job', {
      company: 'Acme',
      title: 'Developer',
      url: 'https://other.test/jobs/9',
    });
    expect(byRole.data?.error.code).toBe('duplicate');
    expect(byRole.data?.error.duplicateCandidates[0]).toMatchObject({
      id: first.id,
      matches: 'company and role',
    });

    expect(prompts).toHaveLength(0);
    expect(await jobCount()).toBe(1);
  });

  it('validates before any confirmation or write', async () => {
    const inputs = [
      { company: '', title: '' },
      { company: 'Acme', url: 'ftp://acme.test/jobs/1' },
      { company: 'Acme', appliedOn: '2026-02-31' },
      { company: 'Acme', appliedOn: '2026-09-05', status: 'saved' },
      { company: 'Acme', status: 'sent' },
    ];
    for (const args of inputs) {
      const result = await call('add_job', args);
      expect(result.response.isError).toBe(true);
    }
    expect(prompts).toHaveLength(0);
    expect(await jobCount()).toBe(0);
  });
});

describe('editing jobs', () => {
  it('refuses a stale revision, then edits only the supplied fields', async () => {
    const id = (
      await addJob(
        db,
        {
          ...blank,
          company: 'Acme',
          title: 'Developer',
          location: 'Berlin',
          notes: 'First note',
          appliedAt: new Date('2026-12-11T12:00:00Z'),
        },
        'applied',
      )
    ).id;
    const before = (await call('get_job', { id })).data!.job;

    // The owner changes the title in the app while the model still holds the old revision.
    await updateJob(db, id, {
      company: 'Acme',
      title: 'Senior Developer',
      location: 'Berlin',
      url: '',
      notes: 'First note',
      appliedAt: new Date('2026-12-11T12:00:00Z'),
    });

    const stale = await call('edit_job', { id, expectedRevision: before.revision, location: 'Munich' });
    expect(stale.data?.error.code).toBe('stale');
    expect(prompts).toHaveLength(0);

    const current = (await call('get_job', { id })).data!.job;
    const result = await call('edit_job', {
      id,
      expectedRevision: current.revision,
      location: 'Munich',
      appliedOn: '2026-09-05',
    });
    expect(result.data?.job).toMatchObject({
      company: 'Acme',
      title: 'Senior Developer',
      location: 'Munich',
      notes: 'First note',
      appliedOn: '2026-09-05',
    });
    expect(result.data?.job.history).toEqual([
      { status: 'applied', on: '2026-09-05', at: expect.any(String) },
    ]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Location: "Berlin" → "Munich"');
    expect(prompts[0]).toContain('Date sent: 2026-12-11 → 2026-09-05');
  });

  it('does not ask about an edit with nothing to change', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme', title: 'Developer' }, 'saved')).id;
    const job = (await call('get_job', { id })).data!.job;

    const unchanged = await call('edit_job', { id, expectedRevision: job.revision, title: 'Developer' });
    expect(unchanged.data?.error.code).toBe('no_changes');

    const empty = await call('edit_job', { id, expectedRevision: job.revision });
    expect(empty.data?.error.code).toBe('no_changes');
    expect(prompts).toHaveLength(0);
  });

  it('refuses when the owner changes the job while the confirmation is open', async () => {
    const id = (await addJob(db, { ...blank, company: 'Acme', title: 'Developer' }, 'saved')).id;
    const before = (await call('get_job', { id })).data!.job;

    duringPrompt = async () => {
      await updateJob(db, id, {
        ...blank,
        company: 'Acme',
        title: 'Owner Title',
        location: 'Owner City',
        appliedAt: null,
      });
    };
    const result = await call('edit_job', {
      id,
      expectedRevision: before.revision,
      location: 'Munich',
    });

    expect(result.data?.error.code).toBe('stale');
    const after = (await call('get_job', { id })).data!.job;
    expect(after).toMatchObject({ title: 'Owner Title', location: 'Owner City' });
  });
});

describe('deleting jobs', () => {
  it('soft-deletes only at the current revision and hides the job everywhere', async () => {
    const id = (
      await addJob(db, { ...blank, company: 'Acme', title: 'Developer' }, 'applied')
    ).id;
    const before = (await call('get_job', { id })).data!.job;

    await updateJob(db, id, { ...blank, company: 'Acme', title: 'Developer', appliedAt: null });
    const stale = await call('delete_job', { id, expectedRevision: before.revision });
    expect(stale.data?.error.code).toBe('stale');
    expect(prompts).toHaveLength(0);
    const [still] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, id));
    expect(still.deletedAt).toBeNull();

    const current = (await call('get_job', { id })).data!.job;
    const result = await call('delete_job', { id, expectedRevision: current.revision });
    expect(result.data).toMatchObject({ deleted: true, id });
    expect(prompts).toHaveLength(1);

    const [row] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, id));
    expect(row.deletedAt).toBeInstanceOf(Date);
    expect((await call('get_job', { id })).response.isError).toBe(true);
    expect((await call('search_jobs', { query: 'Acme' })).data?.jobs).toHaveLength(0);
  });
});

describe('stdio transport', () => {
  it('serves a real client process, including confirmation and readback', async () => {
    const stdio = new Client(
      { name: 'jobfill-mcp-stdio-test', version: '1.0.0' },
      { capabilities: { elicitation: {} } },
    );
    stdio.setRequestHandler(ElicitRequestSchema, async () => ({
      action: 'accept',
      content: { confirm: true },
    }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        'tsx',
        fileURLToPath(new URL('./fixtures/mcp-stdio-server.ts', import.meta.url)),
      ],
      cwd: fileURLToPath(new URL('..', import.meta.url)),
    });
    await stdio.connect(transport);
    try {
      const tools = await stdio.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain('search_jobs');

      const found = await stdio.callTool({ name: 'search_jobs', arguments: { query: 'stdio smoke' } });
      const jobs = (found.structuredContent as { jobs: { id: string }[] }).jobs;
      expect(jobs).toHaveLength(1);
      expect(jobs[0].id).toBeTruthy();

      const added = await stdio.callTool({
        name: 'add_job',
        arguments: { company: 'Stdio Added', title: 'Engineer', status: 'saved' },
      });
      const job = (added.structuredContent as { job: { id: string; revision: number } }).job;
      expect(added.isError).toBeFalsy();

      const edited = await stdio.callTool({
        name: 'edit_job',
        arguments: { id: job.id, expectedRevision: job.revision, location: 'Hamburg' },
      });
      const editedJob = (edited.structuredContent as { job: { location: string; revision: number } }).job;
      expect(editedJob.location).toBe('Hamburg');

      const removed = await stdio.callTool({
        name: 'delete_job',
        arguments: { id: job.id, expectedRevision: editedJob.revision },
      });
      expect((removed.structuredContent as { deleted: boolean }).deleted).toBe(true);

      const gone = await stdio.callTool({ name: 'get_job', arguments: { id: job.id } });
      expect(gone.isError).toBe(true);
    } finally {
      await stdio.close();
    }
  }, 60_000);
});
