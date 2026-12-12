import { z } from 'zod';
import { requireOwner } from '@/lib/auth';
import { db } from '@/lib/db';
import { markJobViewed } from '@/lib/jobs';

/**
 * Records that the owner opened one job, so replies that arrived before now stop being marked
 * new. Display-only: no status, email state or timeline entry changes. The job page sends this
 * after mount with a keepalive request, so a prefetched page never clears the marker and leaving
 * straight away still records the visit.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireOwner();
  const id = z.string().min(1).max(200).safeParse((await params).id);
  if (!id.success) return new Response(null, { status: 400 });
  const marked = await markJobViewed(db, id.data);
  return new Response(null, { status: marked ? 204 : 404 });
}
