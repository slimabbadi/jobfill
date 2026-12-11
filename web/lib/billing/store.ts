import { applyEvent, type BillingRecord } from './entitlements';
import { isAdjustmentEvent, parseEvent } from './events';
import type { Env } from './plans';
import { DEFAULT_TOLERANCE_SECONDS, verifySignature } from './webhook';

/** Who an adjustment (refund or chargeback) belongs to. Adjustments carry no `custom_data`, only Paddle ids. */
export type AdjustmentRef = { transactionId: string; subscriptionId: string | null };

/**
 * What the database layer implements.
 *
 * `update` must run `fn` atomically for that user, or concurrent events (Paddle sends
 * `subscription.created` and `transaction.completed` together) would each read the old record and the second
 * write would erase the first. In Postgres, inside one transaction:
 *
 * 1. `INSERT INTO billing (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, so a first-time payer has a row to lock;
 * 2. `SELECT … FROM billing WHERE user_id = $1 FOR UPDATE`, mapped to a `BillingRecord` (or `emptyRecord(userId)`
 *    for the fresh row);
 * 3. `fn(record)`: synchronous and pure, with no I/O inside, because the transaction may be retried and `fn`
 *    run again;
 * 4. if `fn` returned a different object than it was given, write it back; if it returned the same object,
 *    nothing changed (a redelivery) and no write is needed.
 *
 * There is no event-id table: `applyEvent` is idempotent and order-safe by itself, so a redelivered event
 * returns the same record.
 */
export interface BillingStore {
  update(userId: string, fn: (record: BillingRecord) => BillingRecord): Promise<void>;
  /**
   * The user a refund or chargeback belongs to: the user whose record holds a pass with that `transactionId` or
   * a subscription with that `subscriptionId`, or null when none does yet.
   */
  findUserId(ref: AdjustmentRef): Promise<string | null>;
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
  /** Applied, but the subscription status is one we don't know, so it grants nothing. Worth an alert. */
  | 'unknown_status'
  | 'bad_signature'
  | 'bad_payload'
  | 'not_configured'
  /** A refund or chargeback for a transaction we have no record of yet; it will be retried. */
  | 'unresolved'
  | 'store_failed';

export type WebhookResult = { status: 200 | 400 | 500; outcome: WebhookOutcome; detail?: string };

export function webhookConfigFromEnv(env: Env = process.env): WebhookConfig {
  return { secret: env.PADDLE_WEBHOOK_SECRET ?? '', env };
}

/**
 * Verifies, parses and applies one Paddle notification. 200 means "done, don't resend", including events we
 * ignore. Paddle retries **any** non-200 answer, 400 included (with backoff for about two days on live
 * accounts, three attempts in two minutes in the sandbox), so 400 and 500 differ only in what they tell us: 400
 * is a request that cannot succeed on retry, 500 a failure that may. Log the `outcome` and `detail` of every
 * non-200 and of `unknown_status`. `rawBody` must be the request text exactly as received.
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
    let userId: string;
    if (isAdjustmentEvent(event)) {
      const found = await store.findUserId(event);
      if (!found) return { status: 500, outcome: 'unresolved', detail: `no user has transaction ${event.transactionId} yet; Paddle will retry` };
      userId = found;
    } else {
      userId = event.userId;
    }
    let changed = false;
    await store.update(userId, (before) => {
      const after = applyEvent(before, event);
      changed = after !== before;
      return after;
    });
    if ('rawStatus' in event && event.status === 'unknown') {
      return { status: 200, outcome: 'unknown_status', detail: `subscription ${event.subscriptionId} has unknown status "${event.rawStatus}"; no access granted` };
    }
    return { status: 200, outcome: changed ? 'applied' : 'unchanged' };
  } catch (error) {
    return { status: 500, outcome: 'store_failed', detail: error instanceof Error ? error.message : String(error) };
  }
}
