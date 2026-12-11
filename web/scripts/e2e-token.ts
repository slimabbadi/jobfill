// Prints a fresh device token for the end-to-end test. Run with DATABASE_URL set: tsx scripts/e2e-token.ts
import { db } from '@/lib/db';
import { createDeviceToken } from '@/lib/device-tokens';

console.log(await createDeviceToken(db, 'E2E test'));
process.exit(0);
