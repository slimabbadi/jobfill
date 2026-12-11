import { createHash, timingSafeEqual } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { sortEmail } from '@/lib/classify';
import { db } from '@/lib/db';
import { ingestEmail } from '@/lib/emails';
import { gmailMessage, readGmail } from '@/lib/gmail';

const hash = (s: string) => createHash('sha256').update(s).digest();

function allowed(request: Request): boolean {
  const token = process.env.INGEST_TOKEN;
  if (!token) return false;
  return timingSafeEqual(hash(request.headers.get('authorization') ?? ''), hash(`Bearer ${token}`));
}

/** n8n posts Gmail messages here, repeatedly: ones already seen are skipped. */
export async function POST(request: Request) {
  if (!allowed(request)) return Response.json({ error: 'Wrong or missing token' }, { status: 401 });
  const parsed = gmailMessage.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues }, { status: 400 });
  try {
    const outcome = await ingestEmail(db, readGmail(parsed.data), sortEmail);
    revalidatePath('/', 'layout');
    return Response.json({ outcome });
  } catch (error) {
    // Nothing was stored, so n8n can safely send it again.
    console.error('Email not processed', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Not processed, try again' }, { status: 503 });
  }
}
