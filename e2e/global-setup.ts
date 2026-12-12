import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { freePort } from './ports';
import { seedMutation } from './seed';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const logs = `${root}e2e/output/logs`;

const docker = (...args: string[]) => run('docker', args);
const pnpm = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  run('pnpm', args, { cwd: root, env: { ...process.env, ...env }, maxBuffer: 10 * 1024 * 1024 });

async function until(what: string, timeoutMs: number, ready: () => Promise<boolean>, failure?: () => string | undefined) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const failed = failure?.();
    if (failed) throw new Error(failed);
    if (await ready().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(500);
  }
}

/**
 * Starts a throwaway Postgres and the web app on ports of their own, creates a device token and seeds one job.
 * The extension tests read the result from environment variables. The returned function removes everything.
 */
export default async function globalSetup() {
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });

  const container = `jobfill-e2e-${process.pid}-${randomBytes(3).toString('hex')}`;
  let web: ChildProcess | undefined;

  const teardown = async () => {
    if (web?.pid && web.exitCode === null) {
      // The server is a process group (pnpm, next, its workers); signal all of it.
      try { process.kill(-web.pid, 'SIGTERM'); } catch { /* already gone */ }
      await Promise.race([new Promise((done) => web?.once('exit', done)), sleep(5000)]);
      try { process.kill(-web.pid, 'SIGKILL'); } catch { /* already gone */ }
    }
    await docker('rm', '--force', '--volumes', container).catch((error) => console.error(`Could not remove the test database container ${container}:`, error));
  };

  try {
    if (process.env.JOBFILL_E2E_SKIP_BUILD !== '1' || !existsSync(`${root}dist/chrome-mv3/manifest.json`)) {
      console.log('Building the extension…');
      await pnpm(['build']);
    }

    const dbPort = await freePort();
    await docker(
      'run', '--detach', '--rm', '--name', container, '--label', 'jobfill-e2e=1',
      '--env', 'POSTGRES_USER=jobfill', '--env', 'POSTGRES_PASSWORD=jobfill', '--env', 'POSTGRES_DB=jobfill',
      '--publish', `127.0.0.1:${dbPort}:5432`,
      'postgres:17-alpine', '-c', 'fsync=off',
    );
    await until('Postgres', 60_000, async () => {
      await docker('exec', container, 'pg_isready', '--host', '127.0.0.1', '--username', 'jobfill');
      return true;
    });

    const port = await freePort();
    const server = `http://127.0.0.1:${port}`;
    const env = {
      DATABASE_URL: `postgres://jobfill:jobfill@127.0.0.1:${dbPort}/jobfill`,
      // Dummy values: the test needs neither Google nor Gmail.
      OWNER_EMAIL: 'owner@example.com',
      GOOGLE_CLIENT_ID: 'e2e-client-id',
      GOOGLE_CLIENT_SECRET: 'e2e-client-secret',
      BETTER_AUTH_SECRET: randomBytes(32).toString('base64'),
      BETTER_AUTH_URL: server,
      // Sign-in is skipped only in development mode, so the app runs with `next dev`.
      DEV_SKIP_SIGN_IN: '1',
      NODE_ENV: 'development',
    };

    await pnpm(['--dir', 'web', 'exec', 'drizzle-kit', 'migrate'], env);

    web = spawn('pnpm', ['--dir', 'web', 'exec', 'next', 'dev', '-H', '127.0.0.1', '-p', String(port)], {
      cwd: root, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const log = createWriteStream(`${logs}/web.log`);
    web.stdout?.pipe(log);
    web.stderr?.pipe(log);
    let exited = false;
    web.once('exit', () => { exited = true; });

    await until(
      'the web app', 120_000,
      async () => (await fetch(`${server}/api/health`)).status === 204,
      () => (exited ? `The web app exited early (a \`next dev\` already running in web/ causes this):\n${readFileSync(`${logs}/web.log`, 'utf8').slice(-1500)}` : undefined),
    );

    const { stdout } = await pnpm(['--dir', 'web', 'exec', 'tsx', 'scripts/e2e-token.ts'], env);
    const token = stdout.trim();

    // Seed through the sync API, as a device would. The first request also compiles the route.
    const seeded = await fetch(`${server}/api/sync`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(seedMutation()),
    });
    if (!seeded.ok) throw new Error(`Seeding the job failed: ${seeded.status} ${await seeded.text()}`);
    // Compile the board page now so the first test to open it doesn't wait for it.
    await fetch(`${server}/board`);

    process.env.E2E_SERVER = server;
    process.env.E2E_TOKEN = token;
    process.env.E2E_DATABASE_URL = env.DATABASE_URL;
  } catch (error) {
    await teardown();
    throw error;
  }

  return teardown;
}
