import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';

export async function GET() {
  const headers = { 'cache-control': 'no-store' };
  try {
    await db.execute(sql`select revision from jobs limit 0`);
    return new Response(null, { status: 204, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
