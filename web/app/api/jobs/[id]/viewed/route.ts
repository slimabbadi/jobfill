import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireOwner } from '@/lib/auth';
import { db } from '@/lib/db';
import { markJobViewed } from '@/lib/jobs';

/**
 * Records that the owner opened one job, so replies found before now stop being marked new on
 * Today and the board. Display-only: no status, email state or timeline entry changes. The job
 * page sends this after mount with a keepalive request, so a prefetched page never clears the
 * marker and leaving straight away still records the visit. Both lists are revalidated so a Back
 * or a client-side navigation cannot show the old marker.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireOwner();
  const id = z.string().min(1).max(200).safeParse((await params).id);
  if (!id.success) return new Response(null, { status: 400 });
  const marked = await markJobViewed(db, id.data);
  if (!marked) return new Response(null, { status: 404 });
  revalidatePath('/');
  revalidatePath('/board');
  return new Response(null, { status: 204 });
}
