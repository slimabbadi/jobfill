import { isDeepStrictEqual } from 'node:util';
import {
  bestSubscriptionPlan, isAdjustmentEvent,
  type AdjustmentEvent, type BillingEvent, type EventStatus, type SubscriptionEvent, type TransactionCompleted,
} from './events';
import { PLANS, TIER_RANK, TIERS, type Plan, type PlanId, type Tier } from './plans';
import { isNewer, tsToDate, type Ts } from './timestamps';

/** How long a past-due subscription keeps access, counted from the start of the unpaid billing period. */
export const PAST_DUE_GRACE_DAYS = 7;
/** Extra access for an active subscription past its period end, so a delayed renewal webhook doesn't lock out a paying user. */
export const RENEWAL_LEEWAY_DAYS = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One Paddle subscription. A user can have several; each is ordered and stored under its own id. */
export type SubscriptionState = {
  id: string;
  planId: PlanId;
  tier: Tier;
  /** `null` until a `subscription.*` event is seen; payments alone say the subscription is live. */
  status: EventStatus | null;
  /** End of the billing period Paddle last reported. On `past_due` that period is unpaid, so it is never used to grant access then. */
  currentPeriodEnd: Date | null;
  /** Set while a cancellation is scheduled but the paid period hasn't ended. */
  cancelAt: Date | null;
  canceledAt: Date | null;
  pausedAt: Date | null;
  /** Start of the unpaid period while `past_due`; the grace runs from here. */
  graceFrom: Date | null;
  /**
   * End of the latest period actually paid for: the newest `billing_period.ends_at` of this subscription's
   * `transaction.completed` events, plus the initial period of `created`/`activated`/`trialing`. Only ever grows.
   */
  paidThrough: Date | null;
  /** `occurred_at` of the newest payment, to tell a refund of an old payment from one of the latest. */
  lastPaymentAt: Ts | null;
  /** Set while a full refund or chargeback stands: access ends here regardless of the period. */
  refundedAt: Date | null;
  /** Newest `subscription.*` event that wrote the status fields; older ones are dropped so state never rolls back. */
  asOf: Ts | null;
  asOfEventId: string | null;
};

/** One purchased pass. Ends are derived from the whole list, so late or repeated events can't corrupt them. */
export type PassGrant = {
  transactionId: string;
  planId: PlanId;
  tier: Tier;
  grantedAt: Date;
  /** Set while a full refund or chargeback stands; a revoked pass is skipped when computing access. */
  revokedAt: Date | null;
};

/**
 * What Paddle last said about one adjustment (refund or chargeback). Kept as a log, keyed by adjustment id, so
 * `revokedAt`/`refundedAt` are re-derived and an adjustment arriving before its transaction still lands.
 */
export type AdjustmentState = {
  id: string;
  transactionId: string;
  subscriptionId: string | null;
  /** `revoke`: an approved full refund or chargeback. `restore`: an approved chargeback reversal. */
  kind: 'revoke' | 'restore' | 'none';
  asOf: Ts;
  asOfEventId: string;
};

/** What the future `billing` table stores for one user. */
export type BillingRecord = {
  userId: string;
  paddleCustomerId: string | null;
  subscriptions: Record<string, SubscriptionState>;
  passes: PassGrant[];
  adjustments: Record<string, AdjustmentState>;
  /** Newest event applied, for support and debugging and for deciding whether an event may set the customer id. */
  lastEventId: string | null;
  lastEventAt: Ts | null;
};

export function emptyRecord(userId: string): BillingRecord {
  return { userId, paddleCustomerId: null, subscriptions: {}, passes: [], adjustments: {}, lastEventId: null, lastEventAt: null };
}

function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return b.getTime() > a.getTime() ? b : a;
}

function blankSubscription(id: string, plan: Plan): SubscriptionState {
  return {
    id, planId: plan.id, tier: plan.tier, status: null,
    currentPeriodEnd: null, cancelAt: null, canceledAt: null, pausedAt: null, graceFrom: null,
    paidThrough: null, lastPaymentAt: null, refundedAt: null, asOf: null, asOfEventId: null,
  };
}

function stamp(record: BillingRecord, event: BillingEvent): BillingRecord {
  const newest = record.lastEventAt === null || record.lastEventId === null || isNewer(event.occurredAt, event.id, record.lastEventAt, record.lastEventId);
  return {
    ...record,
    // A stale event may fill in a missing customer id but never replace the one a newer event set.
    paddleCustomerId: record.paddleCustomerId === null || newest ? (event.customerId ?? record.paddleCustomerId) : record.paddleCustomerId,
    ...(newest ? { lastEventId: event.id, lastEventAt: event.occurredAt } : {}),
  };
}

function applyTransaction(record: BillingRecord, event: TransactionCompleted): BillingRecord {
  let passes = record.passes;
  for (const planId of event.planIds) {
    const plan = PLANS[planId];
    if (plan.kind !== 'pass' || passes.some((p) => p.transactionId === event.transactionId && p.planId === planId)) continue;
    passes = [...passes, { transactionId: event.transactionId, planId, tier: plan.tier, grantedAt: tsToDate(event.occurredAt), revokedAt: null }];
  }

  // One subscription plan per transaction, chosen once so the order of line items can't decide the tier.
  const plan = bestSubscriptionPlan(event.planIds);
  let subscriptions = record.subscriptions;
  if (plan && event.subscriptionId) {
    const current = subscriptions[event.subscriptionId] ?? blankSubscription(event.subscriptionId, plan);
    const newestPayment = current.lastPaymentAt === null || event.occurredAt > current.lastPaymentAt;
    subscriptions = {
      ...subscriptions,
      [event.subscriptionId]: {
        ...current,
        // Until a subscription event says otherwise, the newest payment tells which plan this is.
        ...(current.asOf === null && newestPayment ? { planId: plan.id, tier: plan.tier } : {}),
        paidThrough: maxDate(current.paidThrough, event.periodEnd),
        lastPaymentAt: newestPayment ? event.occurredAt : current.lastPaymentAt,
      },
    };
  }
  return { ...record, passes, subscriptions };
}

/** Events that carry the first paid (or trial) period of a subscription. */
const INITIAL_PERIOD_EVENTS = new Set(['subscription.created', 'subscription.activated', 'subscription.trialing']);

function applySubscription(record: BillingRecord, event: SubscriptionEvent): BillingRecord {
  const plan = PLANS[event.planId];
  let sub = record.subscriptions[event.subscriptionId] ?? blankSubscription(event.subscriptionId, plan);

  // The initial period counts as paid whatever the arrival order. Later periods only count through their payments.
  if (INITIAL_PERIOD_EVENTS.has(event.type) && (event.status === 'active' || event.status === 'trialing')) {
    sub = { ...sub, paidThrough: maxDate(sub.paidThrough, event.currentPeriodEnd) };
  }

  if (sub.asOf === null || sub.asOfEventId === null || isNewer(event.occurredAt, event.id, sub.asOf, sub.asOfEventId)) {
    const at = tsToDate(event.occurredAt);
    sub = {
      ...sub,
      planId: plan.id,
      tier: plan.tier,
      status: event.status,
      currentPeriodEnd: event.currentPeriodEnd,
      cancelAt: event.status === 'canceled' ? null : event.scheduledCancelAt,
      canceledAt: event.status === 'canceled' ? (event.canceledAt ?? at) : null,
      pausedAt: event.status === 'paused' ? (event.pausedAt ?? at) : null,
      graceFrom: event.status === 'past_due' ? (event.currentPeriodStart ?? at) : null,
      asOf: event.occurredAt,
      asOfEventId: event.id,
    };
  }
  return { ...record, subscriptions: { ...record.subscriptions, [event.subscriptionId]: sub } };
}

function applyAdjustment(record: BillingRecord, event: AdjustmentEvent): BillingRecord {
  const current = record.adjustments[event.adjustmentId];
  if (current && !isNewer(event.occurredAt, event.id, current.asOf, current.asOfEventId)) return record;
  const kind = event.status !== 'approved' ? 'none' : event.action === 'chargeback_reverse' ? 'restore' : 'revoke';
  return {
    ...record,
    adjustments: {
      ...record.adjustments,
      [event.adjustmentId]: {
        id: event.adjustmentId, transactionId: event.transactionId, subscriptionId: event.subscriptionId,
        kind, asOf: event.occurredAt, asOfEventId: event.id,
      },
    },
  };
}

/**
 * Derives `revokedAt` on passes and `refundedAt` on subscriptions from the adjustment log. The newest approved
 * adjustment per transaction decides, so a chargeback reversal beats the chargeback whichever arrives first.
 * Runs after every event, which is what lets an adjustment ahead of its transaction still take effect.
 */
function reconcile(record: BillingRecord): BillingRecord {
  const latest = new Map<string, AdjustmentState>();
  for (const adjustment of Object.values(record.adjustments)) {
    if (adjustment.kind === 'none') continue;
    const previous = latest.get(adjustment.transactionId);
    if (!previous || isNewer(adjustment.asOf, adjustment.asOfEventId, previous.asOf, previous.asOfEventId)) latest.set(adjustment.transactionId, adjustment);
  }
  const revoked = [...latest.values()].filter((a) => a.kind === 'revoke');

  const passes = record.passes.map((pass) => {
    const adjustment = revoked.find((a) => a.transactionId === pass.transactionId);
    const revokedAt = adjustment ? tsToDate(adjustment.asOf) : null;
    return revokedAt?.getTime() === pass.revokedAt?.getTime() ? pass : { ...pass, revokedAt };
  });

  const subscriptions = Object.fromEntries(
    Object.entries(record.subscriptions).map(([id, sub]) => {
      const cutoff = revoked.filter((a) => a.subscriptionId === id).map((a) => a.asOf).sort().at(-1) ?? null;
      // A payment made after the refund is a new payment: it restores access.
      const applies = cutoff !== null && (sub.lastPaymentAt === null || cutoff >= sub.lastPaymentAt);
      const refundedAt = applies ? tsToDate(cutoff) : null;
      return [id, refundedAt?.getTime() === sub.refundedAt?.getTime() ? sub : { ...sub, refundedAt }];
    }),
  );
  return { ...record, passes, subscriptions };
}

/**
 * Folds one event into a user's record. Applying the same event again returns the same record, and an event
 * older than what's already stored for its subscription (or adjustment) is dropped. Passes and payments are the
 * exception to the ordering rule: a late purchase is still a purchase, so it is added by transaction id, and
 * paid-through only ever grows.
 */
export function applyEvent(record: BillingRecord, event: BillingEvent): BillingRecord {
  const applied = isAdjustmentEvent(event)
    ? applyAdjustment(record, event)
    : event.type === 'transaction.completed'
      ? applyTransaction(record, event)
      : applySubscription(record, event);
  const next = reconcile(stamp(applied, event));
  return isDeepStrictEqual(next, record) ? record : next;
}

/**
 * Pass access per tier, as runs of continuous coverage. Each pass runs from its purchase, or from the end of the
 * previous pass if one is still active, so back-to-back passes merge into one run and a gap stays a gap.
 * Revoked passes (refunded or charged back) are skipped.
 */
export function passRuns(record: BillingRecord, tier: Tier): { start: Date; end: Date }[] {
  const grants = record.passes
    .filter((p) => p.tier === tier && !p.revokedAt)
    .sort((a, b) => a.grantedAt.getTime() - b.grantedAt.getTime() || (a.transactionId < b.transactionId ? -1 : 1));
  const runs: { start: number; end: number }[] = [];
  for (const grant of grants) {
    const last = runs.at(-1);
    const start = last && grant.grantedAt.getTime() <= last.end ? last.end : grant.grantedAt.getTime();
    const end = start + (PLANS[grant.planId].passDays ?? 0) * DAY_MS;
    if (last && start === last.end) last.end = end;
    else runs.push({ start, end });
  }
  return runs.map((run) => ({ start: new Date(run.start), end: new Date(run.end) }));
}

/** When a tier's last pass ends, ignoring gaps. */
export function passEnd(record: BillingRecord, tier: Tier): Date | null {
  return passRuns(record, tier).at(-1)?.end ?? null;
}

export type EntitlementReason =
  | 'subscription'
  | 'subscription_ending'
  | 'subscription_grace'
  | 'pass'
  | 'expired'
  | 'none';

export type Entitlement =
  | { tier: 'free'; reason: 'expired' | 'none'; until?: undefined }
  | { tier: Tier; until: Date; reason: Exclude<EntitlementReason, 'expired' | 'none'> };

type Candidate = { tier: Tier; until: Date; reason: Exclude<EntitlementReason, 'expired' | 'none'> };

function subscriptionCandidate(sub: SubscriptionState): Candidate | null {
  let until: Date | null;
  let reason: Candidate['reason'];
  switch (sub.status) {
    case null:
    case 'active':
    case 'trialing': {
      // A payment can be recorded before the status event that reports the period, so the later of the two counts.
      const end = maxDate(sub.currentPeriodEnd, sub.paidThrough);
      reason = sub.cancelAt ? 'subscription_ending' : 'subscription';
      // No leeway for a scheduled cancellation: no renewal is coming.
      until = end && (sub.cancelAt ? end : new Date(end.getTime() + RENEWAL_LEEWAY_DAYS * DAY_MS));
      break;
    }
    case 'canceled':
      // Never the period Paddle reported last: after a failed renewal that period was never paid.
      until = sub.paidThrough ?? sub.canceledAt;
      reason = 'subscription_ending';
      break;
    case 'past_due':
      until = sub.graceFrom && maxDate(sub.paidThrough, new Date(sub.graceFrom.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS));
      reason = 'subscription_grace';
      break;
    case 'paused':
      until = sub.pausedAt;
      reason = 'subscription_ending';
      break;
    default:
      return null;
  }
  if (!until) return null;
  if (sub.refundedAt && sub.refundedAt.getTime() < until.getTime()) until = sub.refundedAt;
  return { tier: sub.tier, until, reason };
}

/** The highest tier with unexpired access wins; among grants of that tier, the one that lasts longest. */
export function entitlementFor(record: BillingRecord | null, now: Date): Entitlement {
  if (!record) return { tier: 'free', reason: 'none' };
  const candidates: Candidate[] = [];
  for (const sub of Object.values(record.subscriptions)) {
    const candidate = subscriptionCandidate(sub);
    if (candidate) candidates.push(candidate);
  }
  for (const tier of TIERS) {
    const run = passRuns(record, tier).find((r) => r.start.getTime() <= now.getTime() && now.getTime() < r.end.getTime());
    if (run) candidates.push({ tier, until: run.end, reason: 'pass' });
  }
  const live = candidates
    .filter((c) => c.until.getTime() > now.getTime())
    .sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier] || b.until.getTime() - a.until.getTime());
  if (live[0]) return live[0];
  return { tier: 'free', reason: Object.keys(record.subscriptions).length || record.passes.length ? 'expired' : 'none' };
}
