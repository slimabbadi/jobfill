import { z } from 'zod';
import { PLANS, TIER_RANK, planForPriceId, type Env, type Plan, type PlanId } from './plans';
import { normalizeTimestamp, type Ts } from './timestamps';

export const SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due', 'paused', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** A status Paddle sends that we don't know. It is stored and grants nothing, so a new status can't break the endpoint. */
export type EventStatus = SubscriptionStatus | 'unknown';

type Base = {
  /** Paddle's `evt_…` id, the same on every redelivery of one event. */
  id: string;
  /** Normalised, microsecond-precision `occurred_at`; compare as a string (see `timestamps.ts`). */
  occurredAt: Ts;
  customerId: string | null;
};

type Owned = {
  /** Jobfill user id, set as `custom_data.user_id` when the checkout transaction is created. */
  userId: string;
};

export type TransactionCompleted = Base & Owned & {
  type: 'transaction.completed';
  transactionId: string;
  /** Set for subscription payments (first and renewals), null for one-time passes. */
  subscriptionId: string | null;
  /** The plans among the transaction's items; prices that aren't ours are dropped. */
  planIds: PlanId[];
  /** The billing period this payment covers, for subscription payments. */
  periodStart: Date | null;
  periodEnd: Date | null;
};

export type SubscriptionEvent = Base & Owned & {
  /** Any `subscription.*` event: created, updated, activated, trialing, paused, resumed, past_due, canceled, … */
  type: `subscription.${string}`;
  subscriptionId: string;
  status: EventStatus;
  /** Paddle's own status string, kept for logging when `status` is `unknown`. */
  rawStatus: string;
  planId: PlanId;
  /**
   * The billing period Paddle reports. On `past_due` this is the new, unpaid period; it is `null` once the
   * subscription is canceled or paused.
   */
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  /** End of the paid period when a cancellation is scheduled but hasn't happened yet. */
  scheduledCancelAt: Date | null;
  canceledAt: Date | null;
  pausedAt: Date | null;
};

/**
 * A refund or chargeback on a transaction. Paddle's adjustment payload has no `custom_data`, so the user is
 * found through the transaction or subscription id (`BillingStore.findUserId`).
 */
export type AdjustmentEvent = Base & {
  type: 'adjustment.created' | 'adjustment.updated';
  adjustmentId: string;
  transactionId: string;
  subscriptionId: string | null;
  action: 'refund' | 'chargeback' | 'chargeback_reverse';
  status: string;
};

export type BillingEvent = TransactionCompleted | SubscriptionEvent | AdjustmentEvent;

export function isAdjustmentEvent(event: BillingEvent): event is AdjustmentEvent {
  return event.type === 'adjustment.created' || event.type === 'adjustment.updated';
}

export type ParseResult =
  | { kind: 'event'; event: BillingEvent }
  | {
      kind: 'ignored';
      reason: 'unsupported_event_type' | 'no_matching_plan' | 'partial_adjustment' | 'irrelevant_adjustment';
      eventType: string;
    }
  | { kind: 'invalid'; error: string };

const timestamp = z
  .string()
  .refine((value) => normalizeTimestamp(value) !== null, 'invalid timestamp')
  .transform((value) => new Date(value));

/** Keeps the microseconds that `Date` drops, for ordering. */
const orderedTimestamp = z
  .string()
  .transform((value, ctx) => {
    const normalized = normalizeTimestamp(value);
    if (normalized === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid timestamp' });
      return z.NEVER;
    }
    return normalized;
  });

const envelope = z.object({ event_id: z.string().min(1), event_type: z.string().min(1), occurred_at: orderedTimestamp, data: z.unknown() });

const customData = z.record(z.string(), z.unknown()).nullish();
const period = z.object({ starts_at: timestamp.nullish(), ends_at: timestamp }).nullish();

const lineItems = z.array(z.object({ price: z.object({ id: z.string() }).nullish(), price_id: z.string().nullish() }));

const transactionData = z.object({
  id: z.string().min(1),
  customer_id: z.string().nullish(),
  subscription_id: z.string().nullish(),
  custom_data: customData,
  billing_period: period,
  items: lineItems,
});

const subscriptionData = z.object({
  id: z.string().min(1),
  status: z.string(),
  customer_id: z.string().nullish(),
  custom_data: customData,
  canceled_at: timestamp.nullish(),
  paused_at: timestamp.nullish(),
  current_billing_period: period,
  scheduled_change: z.object({ action: z.string(), effective_at: timestamp.nullish() }).nullish(),
  items: lineItems,
});

const adjustmentData = z.object({
  id: z.string().min(1),
  action: z.string(),
  type: z.string(),
  status: z.string(),
  transaction_id: z.string().min(1),
  subscription_id: z.string().nullish(),
  customer_id: z.string().nullish(),
});

const ADJUSTMENT_ACTIONS = ['refund', 'chargeback', 'chargeback_reverse'] as const;

function userIdOf(custom: Record<string, unknown> | null | undefined): string | null {
  const value = custom?.user_id;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function plansOf(items: z.infer<typeof lineItems>, env: Env): Plan[] {
  return items.flatMap((item) => {
    const priceId = item.price?.id ?? item.price_id;
    return (priceId && planForPriceId(priceId, env)) || [];
  });
}

/** The highest-tier subscription plan, so the order of line items never decides the tier. */
export function bestSubscriptionPlan(planIds: readonly PlanId[]): Plan | null {
  let best: Plan | null = null;
  for (const id of planIds) {
    const plan = PLANS[id];
    if (plan.kind === 'subscription' && (!best || TIER_RANK[plan.tier] > TIER_RANK[best.tier])) best = plan;
  }
  return best;
}

function invalid(error: z.ZodError | string): ParseResult {
  return { kind: 'invalid', error: typeof error === 'string' ? error : error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
}

function eventStatus(type: string, status: string): EventStatus {
  // The event type is more specific than the status field, so a cancel can't be undone by a stale status.
  if (type === 'subscription.canceled') return 'canceled';
  if (type === 'subscription.past_due') return 'past_due';
  if (type === 'subscription.paused') return 'paused';
  return SUBSCRIPTION_STATUSES.find((known) => known === status) ?? 'unknown';
}

function parseAdjustment(base: Base, type: 'adjustment.created' | 'adjustment.updated', data: unknown): ParseResult {
  const parsed = adjustmentData.safeParse(data);
  if (!parsed.success) return invalid(parsed.error);
  const adjustment = parsed.data;
  const action = ADJUSTMENT_ACTIONS.find((a) => a === adjustment.action);
  if (!action) return { kind: 'ignored', reason: 'irrelevant_adjustment', eventType: type };
  // Owner policy: a partial refund or chargeback keeps access.
  if (action !== 'chargeback_reverse' && adjustment.type !== 'full') return { kind: 'ignored', reason: 'partial_adjustment', eventType: type };
  return {
    kind: 'event',
    event: {
      ...base,
      type,
      customerId: adjustment.customer_id ?? null,
      adjustmentId: adjustment.id,
      transactionId: adjustment.transaction_id,
      subscriptionId: adjustment.subscription_id ?? null,
      action,
      status: adjustment.status,
    },
  };
}

/**
 * Validates one Paddle notification. Event types we don't use are acknowledged (`ignored`) without
 * looking at their payload, so a new Paddle event can never break the endpoint.
 */
export function parseEvent(rawBody: string, env: Env = process.env): ParseResult {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return invalid('body is not JSON');
  }
  const head = envelope.safeParse(json);
  if (!head.success) return invalid(head.error);
  const { event_id: id, event_type: type, occurred_at: occurredAt, data } = head.data;

  if (type === 'adjustment.created' || type === 'adjustment.updated') {
    return parseAdjustment({ id, occurredAt, customerId: null }, type, data);
  }

  if (type === 'transaction.completed') {
    const parsed = transactionData.safeParse(data);
    if (!parsed.success) return invalid(parsed.error);
    const tx = parsed.data;
    const planIds = plansOf(tx.items, env).map((plan) => plan.id);
    if (planIds.length === 0) return { kind: 'ignored', reason: 'no_matching_plan', eventType: type };
    const userId = userIdOf(tx.custom_data);
    if (!userId) return invalid('custom_data.user_id is missing');
    return {
      kind: 'event',
      event: {
        type, id, occurredAt, userId,
        customerId: tx.customer_id ?? null,
        transactionId: tx.id,
        subscriptionId: tx.subscription_id ?? null,
        planIds,
        periodStart: tx.billing_period?.starts_at ?? null,
        periodEnd: tx.billing_period?.ends_at ?? null,
      },
    };
  }

  if (!type.startsWith('subscription.')) return { kind: 'ignored', reason: 'unsupported_event_type', eventType: type };
  const parsed = subscriptionData.safeParse(data);
  if (!parsed.success) return invalid(parsed.error);
  const sub = parsed.data;
  const plan = bestSubscriptionPlan(plansOf(sub.items, env).map((p) => p.id));
  if (!plan) return { kind: 'ignored', reason: 'no_matching_plan', eventType: type };
  const userId = userIdOf(sub.custom_data);
  if (!userId) return invalid('custom_data.user_id is missing');
  const change = sub.scheduled_change;
  return {
    kind: 'event',
    event: {
      type: type as `subscription.${string}`, id, occurredAt, userId,
      customerId: sub.customer_id ?? null,
      subscriptionId: sub.id,
      status: eventStatus(type, sub.status),
      rawStatus: sub.status,
      planId: plan.id,
      currentPeriodStart: sub.current_billing_period?.starts_at ?? null,
      currentPeriodEnd: sub.current_billing_period?.ends_at ?? null,
      scheduledCancelAt: change?.action === 'cancel' ? (change.effective_at ?? null) : null,
      canceledAt: sub.canceled_at ?? null,
      pausedAt: sub.paused_at ?? null,
    },
  };
}
