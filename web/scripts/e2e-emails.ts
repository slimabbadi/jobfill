// Files replies waiting for the owner, or applications found in mail, for the end-to-end test.
// Run with DATABASE_URL set:
//   tsx scripts/e2e-emails.ts '[{"id":"mail-1","jobId":"job-1","subject":"Interview","kind":"interview"}]'
// Emails already filed under a job take `state: "accepted"`. Found applications take `state: "found"` and may set company, role, from, excerpt, receivedAt,
// wordsKind and phrase. Everything else keeps the pending-reply defaults.
// Add --notify after the list to tell open pages, as the worker does after filing mail.
// Remove the rows again with: tsx scripts/e2e-emails.ts --delete '["mail-1"]'
import { inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { emails } from '@/lib/db/schema';
import type { EmailKind } from '@/lib/db/schema';
import { CHANNEL, notify } from '@/lib/live';

interface Mail {
  id: string;
  jobId?: string;
  subject: string;
  kind: EmailKind;
  state?: 'pending' | 'found' | 'accepted' | 'ignored';
  from?: string;
  excerpt?: string;
  receivedAt?: number;
  phrase?: string;
  wordsKind?: EmailKind | null;
  company?: string;
  role?: string;
}

if (process.argv[2] === '--delete') {
  await db.delete(emails).where(inArray(emails.id, JSON.parse(process.argv[3]) as string[]));
  process.exit(0);
}

const replies = JSON.parse(process.argv[2]) as Mail[];
await db.insert(emails).values(replies.map((reply) => ({
  id: reply.id,
  jobId: reply.jobId ?? null,
  subject: reply.subject,
  kind: reply.kind,
  state: reply.state ?? 'pending',
  from: reply.from ?? 'Recruiter <jobs@example.com>',
  excerpt: reply.excerpt ?? 'Thank you for your application.',
  receivedAt: new Date(reply.receivedAt ?? Date.now()),
  phrase: reply.phrase ?? '',
  wordsKind: reply.wordsKind ?? null,
  company: reply.company ?? '',
  role: reply.role ?? '',
})));
if (process.argv[3] === '--notify') await notify(db, CHANNEL.changed);
process.exit(0);
