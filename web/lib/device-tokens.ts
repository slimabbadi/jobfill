import { createHash, randomBytes } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { Db } from './db';
import { deviceTokens } from './db/schema';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createDeviceToken(db: Db, name: string) {
  const token = randomBytes(32).toString('base64url');
  await db.insert(deviceTokens).values({ id: crypto.randomUUID(), name, hash: hash(token) });
  return token;
}

export function listDeviceTokens(db: Db) {
  const { id, name, createdAt, lastUsedAt } = deviceTokens;
  return db.select({ id, name, createdAt, lastUsedAt }).from(deviceTokens).orderBy(desc(createdAt));
}

export async function revokeDeviceToken(db: Db, id: string) {
  await db.delete(deviceTokens).where(eq(deviceTokens.id, id));
}

export async function canSync(db: Db, authorization: string | null, hasOwnerSession: () => Promise<boolean>) {
  if (authorization === null) return hasOwnerSession();
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization);
  if (!match) return false;
  const [device] = await db.update(deviceTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(deviceTokens.hash, hash(match[1])))
    .returning({ id: deviceTokens.id });
  return !!device;
}
