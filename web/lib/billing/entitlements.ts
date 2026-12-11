import type { BillingEvent, SubscriptionEvent, SubscriptionStatus, TransactionCompleted } from './events';
import { PLANS, TIER_RANK, TIERS, type PlanId, type Tier } from './plans';

export const PAST_DUE_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SubscriptionState = {
  id: string;
  planId: PlanId;
  tier: Tier;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  /** Set while a cancellation is scheduled but the paid period hasn't ended. */
  cancelAt: Date | null;
  /** Newest event that wrote this state; older ones are dropped so state never rolls back. */
  asOf: Date;
  asOfEventId: string;
};

/** One purchased pass. Ends are derived from the whole list, so late or repeated events can't corrupt them. */
export type PassGrant = { transactionId: string; planId: PlanId; tier: Tier; grantedAt: Date };

/** What the future `billing` table stores for one user. */
export type BillingRecord = {
  userId: string;
  paddleCustomerId: string | null;
  subscription: SubscriptionState | null;
  passes: PassGrant[];
  /** Newest event applied, for support and debugging. Ordering for subscriptions uses `subscription.asOf`. */
  lastEventId: string | null;
  lastEventAt: Date | null;
};

export function emptyRecord(userId: string): BillingRecord {
  return { userId, paddleCustomerId: null, subscription: null, passes: [], lastEventId: null, lastEventAt: null };
}

/** Total order on (time, id): equal timestamps still have a winner, so replays stay no-ops. */
function isNewer(at: Date, id: string, thanAt: Date, thanId: string): boolean {
  return at.getTime() > thanAt.getTime() || (at.getTime() === thanAt.getTime() && id > thanId);
}

function stamp(record: BillingRecord, event: BillingEvent): BillingRecord {
  const newest = record.lastEventAt === null || record.lastEventId === null || isNewer(event.occurredAt, event.id, record.lastEventAt, record.lastEventId);
  return {
    ...record,
    paddleCustomerId: event.customerId ?? record.paddleCustomerId,
    ...(newest ? { lastEventId: event.id, lastEventAt: event.occurredAt } : {}),
  };
}

function applyTransaction(record: BillingRecord, event: TransactionCompleted): BillingRecord {
  let next = record;
  for (const planId of event.planIds) {
    const plan = PLANS[planId];
    if (plan.kind === 'pass') {
      if (next.passes.some((p) => p.transactionId === event.transactionId && p.planId === planId)) continue;
      next = stamp({ ...next, passes: [...next.passes, { transactionId: event.transactionId, planId, tier: plan.tier, grantedAt: event.occurredAt }] }, event);
      continue;
    }
    const current = next.subscription;
    if (!event.subscriptionId || (current && !isNewer(event.occurredAt, event.id, current.asOf, current.asOfEventId))) continue;
    const same = current?.id === event.subscriptionId ? current : null;
    next = stamp({
      ...next,
      subscription: {
        id: event.subscriptionId,
        planId,
        tier: plan.tier,
        // A payment went through, so the subscription is live, unless Paddle already told us it ended.
        status: same?.status === 'canceled' ? 'canceled' : 'active',
        currentPeriodEnd: event.periodEnd ?? same?.currentPeriodEnd ?? null,
        cancelAt: same?.cancelAt ?? null,
        asOf: event.occurredAt,
        asOfEventId: event.id,
      },
    }, event);
  }
  return next;
}

function applySubscription(record: BillingRecord, event: SubscriptionEvent): BillingRecord {
  const current = record.subscription;
  if (current && !isNewer(event.occurredAt, event.id, current.asOf, current.asOfEventId)) return record;
  const same = current?.id === event.subscriptionId ? current : null;
  // Paddle nulls the billing period on cancel; the period already paid for is the last one we saw.
  const currentPeriodEnd = event.currentPeriodEnd ?? same?.currentPeriodEnd ?? (event.status === 'canceled' ? event.canceledAt : null);
  return stamp({
    ...record,
    subscription: {
      id: event.subscriptionId,
      planId: event.planId,
      tier: PLANS[event.planId].tier,
      status: event.status,
      currentPeriodEnd,
      cancelAt: event.status === 'canceled' ? null : event.scheduledCancelAt,
      asOf: event.occurredAt,
      asOfEventId: event.id,
    },
  }, event);
}

/**
 * Folds one event into a user's record. Applying the same event again returns the same record, and an
 * event older than what's already stored for the subscription is dropped. Passes are the exception to
 * the ordering rule: a late pass purchase is still a purchase, so it is added by transaction id.
 * Assumes one live subscription per user.
 */
export function applyEvent(record: BillingRecord, event: BillingEvent): BillingRecord {
  return event.type === 'transaction.completed' ? applyTransaction(record, event) : applySubscription(record, event);
}

/**
 * Pass access per tier, as runs of continuous coverage. Each pass runs from its purchase, or from the end of the
 * previous pass if one is still active, so back-to-back passes merge into one run and a gap stays a gap.
 */
export function passRuns(record: BillingRecord, tier: Tier): { start: Date; end: Date }[] {
  const grants = record.passes
    .filter((p) => p.tier === tier)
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
  const end = sub.currentPeriodEnd;
  if (!end) return null;
  switch (sub.status) {
    case 'active':
    case 'trialing':
      return { tier: sub.tier, until: end, reason: sub.cancelAt ? 'subscription_ending' : 'subscription' };
    case 'canceled':
      return { tier: sub.tier, until: end, reason: 'subscription_ending' };
    case 'past_due':
      return { tier: sub.tier, until: new Date(end.getTime() + PAST_DUE_GRACE_DAYS * DAY_MS), reason: 'subscription_grace' };
    case 'paused':
      return null;
  }
}

/** The highest tier with unexpired access wins; among grants of that tier, the one that lasts longest. */
export function entitlementFor(record: BillingRecord | null, now: Date): Entitlement {
  if (!record) return { tier: 'free', reason: 'none' };
  const candidates: Candidate[] = [];
  const sub = record.subscription && subscriptionCandidate(record.subscription);
  if (sub) candidates.push(sub);
  for (const tier of TIERS) {
    const run = passRuns(record, tier).find((r) => r.start.getTime() <= now.getTime() && now.getTime() < r.end.getTime());
    if (run) candidates.push({ tier, until: run.end, reason: 'pass' });
  }
  const live = candidates
    .filter((c) => c.until.getTime() > now.getTime())
    .sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier] || b.until.getTime() - a.until.getTime());
  if (live[0]) return live[0];
  return { tier: 'free', reason: record.subscription || record.passes.length ? 'expired' : 'none' };
}
