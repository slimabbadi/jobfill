import { z } from 'zod';
import { planForPriceId, type Env, type PlanId } from './plans';

export const SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due', 'paused', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

type Base = {
  /** Paddle's `evt_…` id, the same on every redelivery of one event. */
  id: string;
  occurredAt: Date;
  /** Jobfill user id, set as `custom_data.user_id` at checkout. */
  userId: string;
  customerId: string | null;
};

export type TransactionCompleted = Base & {
  type: 'transaction.completed';
  transactionId: string;
  /** Set for subscription payments (first and renewals), null for one-time passes. */
  subscriptionId: string | null;
  /** The plans among the transaction's items; prices that aren't ours are dropped. */
  planIds: PlanId[];
  /** End of the billing period this payment covers, for subscription payments. */
  periodEnd: Date | null;
};

export type SubscriptionEvent = Base & {
  type: 'subscription.created' | 'subscription.updated' | 'subscription.canceled' | 'subscription.past_due';
  subscriptionId: string;
  status: SubscriptionStatus;
  planId: PlanId;
  /** Paddle sends `null` here once a subscription is canceled. */
  currentPeriodEnd: Date | null;
  /** End of the paid period when a cancellation is scheduled but hasn't happened yet. */
  scheduledCancelAt: Date | null;
  canceledAt: Date | null;
};

export type BillingEvent = TransactionCompleted | SubscriptionEvent;

export type ParseResult =
  | { kind: 'event'; event: BillingEvent }
  | { kind: 'ignored'; reason: 'unsupported_event_type' | 'no_matching_plan'; eventType: string }
  | { kind: 'invalid'; error: string };

const timestamp = z
  .string()
  .refine((value) => !Number.isNaN(new Date(value).getTime()), 'invalid timestamp')
  .transform((value) => new Date(value));

const envelope = z.object({ event_id: z.string().min(1), event_type: z.string().min(1), occurred_at: timestamp, data: z.unknown() });

const customData = z.record(z.string(), z.unknown()).nullish();
const period = z.object({ ends_at: timestamp }).nullish();

const transactionData = z.object({
  id: z.string().min(1),
  customer_id: z.string().nullish(),
  subscription_id: z.string().nullish(),
  custom_data: customData,
  billing_period: period,
  items: z.array(z.object({ price: z.object({ id: z.string() }).nullish(), price_id: z.string().nullish() })),
});

const subscriptionData = z.object({
  id: z.string().min(1),
  status: z.enum(SUBSCRIPTION_STATUSES),
  customer_id: z.string().nullish(),
  custom_data: customData,
  canceled_at: timestamp.nullish(),
  current_billing_period: period,
  scheduled_change: z.object({ action: z.string(), effective_at: timestamp.nullish() }).nullish(),
  items: z.array(z.object({ price: z.object({ id: z.string() }).nullish(), price_id: z.string().nullish() })),
});

const SUBSCRIPTION_TYPES = ['subscription.created', 'subscription.updated', 'subscription.canceled', 'subscription.past_due'] as const;

function userIdOf(custom: Record<string, unknown> | null | undefined): string | null {
  const value = custom?.user_id;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function priceIds(items: { price?: { id: string } | null; price_id?: string | null }[]): string[] {
  return items.flatMap((item) => item.price?.id ?? item.price_id ?? []);
}

function invalid(error: z.ZodError | string): ParseResult {
  return { kind: 'invalid', error: typeof error === 'string' ? error : error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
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

  if (type === 'transaction.completed') {
    const parsed = transactionData.safeParse(data);
    if (!parsed.success) return invalid(parsed.error);
    const tx = parsed.data;
    const planIds = priceIds(tx.items).flatMap((priceId) => planForPriceId(priceId, env)?.id ?? []);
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
        periodEnd: tx.billing_period?.ends_at ?? null,
      },
    };
  }

  const subscriptionType = SUBSCRIPTION_TYPES.find((t) => t === type);
  if (!subscriptionType) return { kind: 'ignored', reason: 'unsupported_event_type', eventType: type };
  const parsed = subscriptionData.safeParse(data);
  if (!parsed.success) return invalid(parsed.error);
  const sub = parsed.data;
  const plan = priceIds(sub.items).flatMap((priceId) => planForPriceId(priceId, env) ?? []).find((p) => p.kind === 'subscription');
  if (!plan) return { kind: 'ignored', reason: 'no_matching_plan', eventType: type };
  const userId = userIdOf(sub.custom_data);
  if (!userId) return invalid('custom_data.user_id is missing');
  const change = sub.scheduled_change;
  return {
    kind: 'event',
    event: {
      type: subscriptionType, id, occurredAt, userId,
      customerId: sub.customer_id ?? null,
      subscriptionId: sub.id,
      // The event type is more specific than the status field, so a cancel can't be undone by a stale status.
      status: subscriptionType === 'subscription.canceled' ? 'canceled' : subscriptionType === 'subscription.past_due' ? 'past_due' : sub.status,
      planId: plan.id,
      currentPeriodEnd: sub.current_billing_period?.ends_at ?? null,
      scheduledCancelAt: change?.action === 'cancel' ? (change.effective_at ?? null) : null,
      canceledAt: sub.canceled_at ?? null,
    },
  };
}
