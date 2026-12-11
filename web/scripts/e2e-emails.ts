// Files replies waiting for the owner, for the end-to-end test. Run with DATABASE_URL set:
//   tsx scripts/e2e-emails.ts '[{"id":"mail-1","jobId":"job-1","subject":"Interview","kind":"interview"}]'
import { db } from '@/lib/db';
import { emails } from '@/lib/db/schema';
import type { EmailKind } from '@/lib/db/schema';

const replies = JSON.parse(process.argv[2]) as { id: string; jobId: string; subject: string; kind: EmailKind }[];
await db.insert(emails).values(replies.map((reply) => ({
  ...reply,
  from: 'Recruiter <jobs@example.com>',
  excerpt: 'Thank you for your application.',
  receivedAt: new Date(),
  phrase: '',
  state: 'pending' as const,
})));
process.exit(0);
