import { syncCursor, syncMutation } from '@shared/sync-protocol';
import { viewer } from '@/lib/auth';
import { db } from '@/lib/db';
import { canSync } from '@/lib/device-tokens';
import { mutateJob, pullChanges } from '@/lib/sync-jobs';

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const signedIn = async () => (await viewer()) === 'owner';
const allowed = (request: Request) => canSync(db, request.headers.get('authorization'), signedIn);

export async function GET(request: Request) {
  if (!(await allowed(request))) return json({ error: 'Sign in or provide a valid device token.' }, 401);
  const raw = new URL(request.url).searchParams.get('cursor') ?? '0';
  const cursor = syncCursor.safeParse(/^\d+$/.test(raw) ? Number(raw) : NaN);
  if (!cursor.success) return json({ error: 'Use a nonnegative integer for the cursor.' }, 400);
  return json(await pullChanges(db, cursor.data));
}

export async function POST(request: Request) {
  if (!(await allowed(request))) return json({ error: 'Sign in or provide a valid device token.' }, 401);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json({ error: 'Send the job change as application/json.' }, 415);
  }
  // eslint-disable-next-line jobfill/no-swallowed-rejection -- a body that is not JSON fails the schema below and gets the 400
  const mutation = syncMutation.safeParse(await request.json().catch(() => undefined));
  if (!mutation.success) return json({ error: 'Check the job change and try again.' }, 400);
  const change = await mutateJob(db, mutation.data);
  return change ? json(change) : json({ error: 'Job not found.' }, 404);
}
