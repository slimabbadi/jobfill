// Sets what the worker last recorded about Gmail, without talking to Google, so the end-to-end test
// can see each health state. Run with DATABASE_URL set:
//   tsx scripts/e2e-gmail.ts '{"needsReauth":true,"problem":"...","lastSuccessAt":1734000000000}'
// Remove the connection again with: tsx scripts/e2e-gmail.ts --clear
import { db } from '@/lib/db';
import { gmailAccount } from '@/lib/db/schema';

if (process.argv[2] === '--clear') {
  await db.delete(gmailAccount);
  process.exit(0);
}

const state = JSON.parse(process.argv[2]) as {
  needsReauth?: boolean;
  problem?: string;
  lastSuccessAt?: number;
  lastRunAt?: number;
};
const values = {
  email: 'owner@example.com',
  // The page never decrypts this; only disconnecting and the worker do, and neither runs here.
  refreshToken: 'e2e-not-decrypted',
  needsReauth: state.needsReauth ?? false,
  problem: state.problem ?? '',
  lastSuccessAt: state.lastSuccessAt === undefined ? null : new Date(state.lastSuccessAt),
  lastRunAt: state.lastRunAt === undefined ? null : new Date(state.lastRunAt),
};
await db.insert(gmailAccount).values({ id: 'me', ...values }).onConflictDoUpdate({ target: gmailAccount.id, set: values });
process.exit(0);
