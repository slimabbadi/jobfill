import { applyEvent, emptyRecord, type BillingRecord } from './entitlements';
import { parseEvent } from './events';
import type { Env } from './plans';
import { DEFAULT_TOLERANCE_SECONDS, verifySignature } from './webhook';

/**
 * What the database layer implements. `save` must also remember `eventId` as handled, and callers should
 * make the load-then-save pair for one user atomic (see README, "Concurrency").
 */
export interface BillingStore {
  load(userId: string): Promise<BillingRecord | null>;
  save(userId: string, record: BillingRecord, eventId: string): Promise<void>;
}

export type WebhookConfig = {
  secret: string;
  /** Where price ids are read from; defaults to `process.env`. */
  env?: Env;
  toleranceSeconds?: number;
};

export type WebhookOutcome =
  | 'applied'
  | 'unchanged'
  | 'ignored'
  | 'bad_signature'
  | 'bad_payload'
  | 'not_configured'
  | 'store_failed';

export type WebhookResult = { status: 200 | 400 | 500; outcome: WebhookOutcome; detail?: string };

export function webhookConfigFromEnv(env: Env = process.env): WebhookConfig {
  return { secret: env.PADDLE_WEBHOOK_SECRET ?? '', env };
}

/**
 * Verifies, parses and applies one Paddle notification. 200 means "done, don't resend" (including events we
 * ignore); 400 is a request that will never succeed; 500 asks Paddle to retry because our store failed.
 * `rawBody` must be the request text exactly as received.
 */
export async function handleWebhook(
  rawBody: string,
  headers: Headers,
  store: BillingStore,
  now: Date,
  config: WebhookConfig = webhookConfigFromEnv(),
): Promise<WebhookResult> {
  if (!config.secret) return { status: 500, outcome: 'not_configured', detail: 'PADDLE_WEBHOOK_SECRET is not set' };

  const signature = verifySignature(rawBody, headers.get('paddle-signature'), config.secret, now, config.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS);
  if (!signature.ok) return { status: 400, outcome: 'bad_signature', detail: signature.reason };

  const parsed = parseEvent(rawBody, config.env ?? process.env);
  if (parsed.kind === 'invalid') return { status: 400, outcome: 'bad_payload', detail: parsed.error };
  if (parsed.kind === 'ignored') return { status: 200, outcome: 'ignored', detail: `${parsed.eventType}: ${parsed.reason}` };

  const { event } = parsed;
  try {
    const before = (await store.load(event.userId)) ?? emptyRecord(event.userId);
    const after = applyEvent(before, event);
    if (after === before) return { status: 200, outcome: 'unchanged' };
    await store.save(event.userId, after, event.id);
    return { status: 200, outcome: 'applied' };
  } catch (error) {
    return { status: 500, outcome: 'store_failed', detail: error instanceof Error ? error.message : String(error) };
  }
}
