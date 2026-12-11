import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyEvent, emptyRecord, entitlementFor, passEnd, PAST_DUE_GRACE_DAYS, RENEWAL_LEEWAY_DAYS, type BillingRecord } from '@/lib/billing/entitlements';
import { parseEvent, type BillingEvent } from '@/lib/billing/events';
import { PLANS, planForPriceId } from '@/lib/billing/plans';
import { handleWebhook, type BillingStore, type WebhookConfig } from '@/lib/billing/store';
import { isNewer, normalizeTimestamp, tsToDate } from '@/lib/billing/timestamps';
import { verifySignature } from '@/lib/billing/webhook';

const SECRET = 'pdl_ntfset_01invented_secret';
const ENV = {
  PADDLE_PRICE_CLOUD_MONTHLY: 'pri_cloud_monthly',
  PADDLE_PRICE_CLOUD_PASS: 'pri_cloud_pass',
  PADDLE_PRICE_AI_MONTHLY: 'pri_ai_monthly',
  PADDLE_PRICE_AI_PASS: 'pri_ai_pass',
};
const CONFIG: WebhookConfig = { secret: SECRET, env: ENV };
const DAY = 86_400_000;
const T0 = new Date('2026-12-01T10:00:00.000Z');
const at = (days: number, ms = 0) => new Date(T0.getTime() + days * DAY + ms);

let counter = 0;
const eventId = () => `evt_01invented${String(++counter).padStart(13, '0')}`;

type Item = { price: { id: string } };
const items = (...priceIds: string[]): Item[] => priceIds.map((id) => ({ price: { id } }));

const SUB = 'sub_01invented00000000000001';
const CUSTOMER = 'ctm_01invented00000000000001';

/** Payload shapes follow Paddle's documented notification examples; every id and value is invented. */
function transactionBody(o: {
  id?: string; at: Date; txn?: string; sub?: string | null; prices: string[]; userId?: string | null;
  periodStart?: Date; periodEnd?: Date; customerId?: string; occurredAt?: string;
}) {
  return JSON.stringify({
    event_id: o.id ?? eventId(),
    event_type: 'transaction.completed',
    occurred_at: o.occurredAt ?? o.at.toISOString(),
    notification_id: 'ntf_01invented0000000000000000',
    data: {
      id: o.txn ?? 'txn_01invented00000000000001',
      status: 'completed',
      customer_id: o.customerId ?? CUSTOMER,
      subscription_id: o.sub ?? null,
      origin: o.sub ? 'subscription_recurring' : 'web',
      custom_data: o.userId === null ? null : { user_id: o.userId ?? 'user_1' },
      billing_period: o.periodEnd ? { starts_at: (o.periodStart ?? o.at).toISOString(), ends_at: o.periodEnd.toISOString() } : null,
      items: items(...o.prices).map((item) => ({ ...item, quantity: 1 })),
    },
  });
}

type SubscriptionEventType =
  | 'subscription.created' | 'subscription.updated' | 'subscription.canceled' | 'subscription.past_due'
  | 'subscription.paused' | 'subscription.resumed' | 'subscription.activated' | 'subscription.trialing';

const DEFAULT_STATUS: Partial<Record<SubscriptionEventType, string>> = {
  'subscription.canceled': 'canceled',
  'subscription.past_due': 'past_due',
  'subscription.paused': 'paused',
  'subscription.trialing': 'trialing',
};

function subscriptionBody(o: {
  type: SubscriptionEventType;
  at: Date;
  id?: string;
  sub?: string;
  status?: string;
  /** One price, or several for a multi-item subscription. */
  price?: string | string[];
  periodStart?: Date;
  /** `undefined` means "a month after `at(0)`", except for cancel and pause, which Paddle sends with no period. `null` forces no period. */
  periodEnd?: Date | null;
  scheduledCancel?: Date;
  userId?: string | null;
  customerId?: string;
  occurredAt?: string;
}) {
  const noPeriod = o.periodEnd === null || (o.periodEnd === undefined && (o.type === 'subscription.canceled' || o.type === 'subscription.paused'));
  return JSON.stringify({
    event_id: o.id ?? eventId(),
    event_type: o.type,
    occurred_at: o.occurredAt ?? o.at.toISOString(),
    notification_id: 'ntf_01invented0000000000000001',
    data: {
      id: o.sub ?? SUB,
      status: o.status ?? DEFAULT_STATUS[o.type] ?? 'active',
      customer_id: o.customerId ?? CUSTOMER,
      custom_data: o.userId === null ? null : { user_id: o.userId ?? 'user_1' },
      collection_mode: 'automatic',
      paused_at: o.type === 'subscription.paused' ? o.at.toISOString() : null,
      canceled_at: o.type === 'subscription.canceled' ? o.at.toISOString() : null,
      current_billing_period: noPeriod
        ? null
        : { starts_at: (o.periodStart ?? at(0)).toISOString(), ends_at: (o.periodEnd ?? at(30)).toISOString() },
      scheduled_change: o.scheduledCancel ? { action: 'cancel', effective_at: o.scheduledCancel.toISOString(), resume_at: null } : null,
      items: items(...[o.price ?? 'pri_cloud_monthly'].flat()).map((item) => ({ ...item, status: 'active', quantity: 1 })),
    },
  });
}

/** Adjustments carry no `custom_data`, so the user is found through the transaction or subscription id. */
function adjustmentBody(o: {
  type?: 'adjustment.created' | 'adjustment.updated';
  id?: string;
  at: Date;
  adjustment?: string;
  txn?: string;
  sub?: string | null;
  action?: string;
  kind?: 'full' | 'partial';
  status?: string;
}) {
  return JSON.stringify({
    event_id: o.id ?? eventId(),
    event_type: o.type ?? 'adjustment.created',
    occurred_at: o.at.toISOString(),
    notification_id: 'ntf_01invented0000000000000002',
    data: {
      id: o.adjustment ?? 'adj_01invented00000000000001',
      action: o.action ?? 'refund',
      type: o.kind ?? 'full',
      transaction_id: o.txn ?? 'txn_01invented00000000000001',
      subscription_id: o.sub ?? null,
      customer_id: CUSTOMER,
      reason: 'error',
      currency_code: 'EUR',
      status: o.status ?? 'approved',
      created_at: o.at.toISOString(),
      updated_at: o.at.toISOString(),
    },
  });
}

function event(body: string): BillingEvent {
  const parsed = parseEvent(body, ENV);
  if (parsed.kind !== 'event') throw new Error(`expected an event, got ${JSON.stringify(parsed)}`);
  return parsed.event;
}

const apply = (record: BillingRecord, ...bodies: string[]) => bodies.reduce((r, body) => applyEvent(r, event(body)), record);
const fresh = () => emptyRecord('user_1');

function sign(body: string, ts: Date, secret = SECRET) {
  const seconds = Math.floor(ts.getTime() / 1000);
  return `ts=${seconds};h1=${createHmac('sha256', secret).update(`${seconds}:${body}`).digest('hex')}`;
}

describe('plans', () => {
  it('resolves price ids from the environment and nothing else', () => {
    expect(planForPriceId('pri_ai_pass', ENV)).toBe(PLANS['ai-pass']);
    expect(planForPriceId('pri_unknown', ENV)).toBeNull();
    expect(planForPriceId('pri_ai_pass', {})).toBeNull();
    expect(planForPriceId('', { PADDLE_PRICE_AI_PASS: '' })).toBeNull();
  });

  it('describes passes as 90 days and subscriptions as open-ended', () => {
    expect(PLANS['cloud-pass']).toMatchObject({ kind: 'pass', tier: 'cloud', passDays: 90 });
    expect(PLANS['ai-pass']).toMatchObject({ kind: 'pass', tier: 'ai', passDays: 90 });
    expect(PLANS['cloud-monthly']).toMatchObject({ kind: 'subscription', tier: 'cloud' });
    expect(PLANS['ai-monthly'].passDays).toBeUndefined();
  });
});

describe('signature verification', () => {
  const body = '{"event_id":"evt_1"}';
  const now = at(0);

  it('accepts a valid signature', () => {
    expect(verifySignature(body, sign(body, now), SECRET, now)).toEqual({ ok: true });
  });

  it('rejects a wrong secret and a tampered body', () => {
    expect(verifySignature(body, sign(body, now, 'other'), SECRET, now)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySignature(`${body} `, sign(body, now), SECRET, now)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('rejects a tampered timestamp', () => {
    const [, h1] = sign(body, now).split(';');
    const forged = `ts=${Math.floor(now.getTime() / 1000) + 1};${h1}`;
    expect(verifySignature(body, forged, SECRET, now)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('rejects timestamps older than five minutes, and ones from the future', () => {
    expect(verifySignature(body, sign(body, new Date(now.getTime() - 299_000)), SECRET, now).ok).toBe(true);
    expect(verifySignature(body, sign(body, new Date(now.getTime() - 301_000)), SECRET, now)).toEqual({ ok: false, reason: 'expired' });
    expect(verifySignature(body, sign(body, new Date(now.getTime() + 301_000)), SECRET, now)).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects missing and malformed headers', () => {
    expect(verifySignature(body, null, SECRET, now)).toEqual({ ok: false, reason: 'missing' });
    expect(verifySignature(body, '', SECRET, now)).toEqual({ ok: false, reason: 'missing' });
    for (const header of ['garbage', 'ts=abc;h1=00', `ts=${Math.floor(now.getTime() / 1000)}`, 'h1=' + 'a'.repeat(64)]) {
      expect(verifySignature(body, header, SECRET, now)).toEqual({ ok: false, reason: 'malformed' });
    }
  });

  it('accepts any matching h1 while Paddle rotates secrets', () => {
    const good = sign(body, now);
    const stale = `h1=${'0'.repeat(64)}`;
    expect(verifySignature(body, `${good};${stale}`, SECRET, now).ok).toBe(true);
    expect(verifySignature(body, `${stale};${good}`, SECRET, now).ok).toBe(true);
  });
});

describe('event parsing', () => {
  it('reads a pass purchase', () => {
    const e = event(transactionBody({ at: at(0), prices: ['pri_cloud_pass'] }));
    expect(e).toMatchObject({ type: 'transaction.completed', userId: 'user_1', subscriptionId: null, planIds: ['cloud-pass'], customerId: 'ctm_01invented00000000000001' });
  });

  it('reads a first subscription payment with its period end', () => {
    const e = event(transactionBody({ at: at(0), sub: 'sub_1', prices: ['pri_ai_monthly'], periodEnd: at(30) }));
    expect(e).toMatchObject({ subscriptionId: 'sub_1', planIds: ['ai-monthly'], periodEnd: at(30) });
  });

  it.each([
    'subscription.created', 'subscription.updated', 'subscription.canceled', 'subscription.past_due',
    'subscription.paused', 'subscription.resumed', 'subscription.activated', 'subscription.trialing',
  ] as const)('reads %s', (type) => {
    const e = event(subscriptionBody({ type, at: at(1), periodEnd: type === 'subscription.canceled' || type === 'subscription.paused' ? undefined : at(30) }));
    expect(e).toMatchObject({ type, subscriptionId: SUB, planId: 'cloud-monthly', userId: 'user_1' });
  });

  it('derives status from the event type for paused, and trusts the payload for resumed, activated and trialing', () => {
    expect(event(subscriptionBody({ type: 'subscription.paused', at: at(1), status: 'active' }))).toMatchObject({ status: 'paused', pausedAt: at(1) });
    expect(event(subscriptionBody({ type: 'subscription.resumed', at: at(1) }))).toMatchObject({ status: 'active' });
    expect(event(subscriptionBody({ type: 'subscription.trialing', at: at(1) }))).toMatchObject({ status: 'trialing' });
  });

  it('keeps the billing period start of a subscription event', () => {
    const e = event(subscriptionBody({ type: 'subscription.past_due', at: at(30), periodStart: at(30), periodEnd: at(60) }));
    expect(e).toMatchObject({ currentPeriodStart: at(30), currentPeriodEnd: at(60) });
  });

  it('reads the period of a subscription payment', () => {
    const e = event(transactionBody({ at: at(30), sub: SUB, prices: ['pri_cloud_monthly'], periodStart: at(30), periodEnd: at(60) }));
    expect(e).toMatchObject({ periodEnd: at(60) });
  });

  it('keeps the microseconds of occurred_at', () => {
    const e = event(subscriptionBody({ type: 'subscription.created', at: at(0), occurredAt: '2026-12-01T10:00:00.123456Z' }));
    expect(e.occurredAt).toBe('2026-12-01T10:00:00.123456Z');
  });

  it.each([
    ['refund', 'full', 'approved'],
    ['chargeback', 'full', 'pending_approval'],
    ['chargeback_reverse', 'full', 'approved'],
  ] as const)('reads an adjustment.created %s (%s, %s) without needing a user id', (action, kind, status) => {
    const body = adjustmentBody({ at: at(5), action, kind, status, sub: SUB });
    expect(event(body)).toMatchObject({ type: 'adjustment.created', transactionId: 'txn_01invented00000000000001', subscriptionId: SUB, action, status });
  });

  it('reads adjustment.updated', () => {
    expect(event(adjustmentBody({ type: 'adjustment.updated', at: at(6) }))).toMatchObject({ type: 'adjustment.updated' });
  });

  it.each(['credit', 'credit_reverse', 'chargeback_warning', 'chargeback_warning_reverse'])('ignores the %s adjustment action', (action) => {
    expect(parseEvent(adjustmentBody({ at: at(5), action }), ENV)).toMatchObject({ kind: 'ignored', reason: 'irrelevant_adjustment' });
  });

  it('derives status from the event type for cancel and past_due', () => {
    expect(event(subscriptionBody({ type: 'subscription.canceled', at: at(1), status: 'active' }))).toMatchObject({ status: 'canceled' });
    expect(event(subscriptionBody({ type: 'subscription.past_due', at: at(1), status: 'active' }))).toMatchObject({ status: 'past_due' });
  });

  it('reads a scheduled cancellation', () => {
    const e = event(subscriptionBody({ type: 'subscription.updated', at: at(1), scheduledCancel: at(30) }));
    expect(e).toMatchObject({ status: 'active', scheduledCancelAt: at(30) });
  });

  it('acknowledges unknown event types without looking at their data', () => {
    const body = JSON.stringify({ event_id: 'evt_1', event_type: 'address.created', occurred_at: at(0).toISOString(), data: 'whatever' });
    expect(parseEvent(body, ENV)).toEqual({ kind: 'ignored', reason: 'unsupported_event_type', eventType: 'address.created' });
  });

  it('ignores purchases of prices that are not ours', () => {
    expect(parseEvent(transactionBody({ at: at(0), prices: ['pri_someone_elses'] }), ENV)).toMatchObject({ kind: 'ignored', reason: 'no_matching_plan' });
    expect(parseEvent(subscriptionBody({ type: 'subscription.created', at: at(0), price: 'pri_someone_elses' }), ENV)).toMatchObject({ kind: 'ignored', reason: 'no_matching_plan' });
  });

  it.each([
    ['non-JSON', 'not json'],
    ['a JSON array', '[]'],
    ['a missing event id', JSON.stringify({ event_type: 'subscription.created', occurred_at: at(0).toISOString(), data: {} })],
    ['a bad timestamp', JSON.stringify({ event_id: 'e', event_type: 'address.created', occurred_at: 'yesterday', data: {} })],
    ['a subscription without data', JSON.stringify({ event_id: 'e', event_type: 'subscription.created', occurred_at: at(0).toISOString(), data: {} })],
    ['an adjustment without a transaction id', JSON.stringify({ event_id: 'e', event_type: 'adjustment.created', occurred_at: at(0).toISOString(), data: { id: 'adj_1', action: 'refund', type: 'full', status: 'approved' } })],
    ['a missing user id', transactionBody({ at: at(0), prices: ['pri_cloud_pass'], userId: null })],
    ['a missing subscription user id', subscriptionBody({ type: 'subscription.created', at: at(0), userId: null })],
  ])('rejects %s', (_name, body) => {
    expect(parseEvent(body, ENV).kind).toBe('invalid');
  });
});

describe('applying events', () => {
  const created = () => subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) });

  it('subscription.created grants the tier until the period end', () => {
    const record = apply(fresh(), created());
    expect(record).toMatchObject({ paddleCustomerId: CUSTOMER, subscriptions: { [SUB]: { id: SUB, status: 'active', tier: 'cloud' } } });
    expect(entitlementFor(record, at(10))).toEqual({ tier: 'cloud', until: at(31), reason: 'subscription' });
    expect(entitlementFor(record, at(31))).toEqual({ tier: 'free', reason: 'expired' });
  });

  it('the first subscription payment grants access even if subscription.created is lost', () => {
    const record = apply(fresh(), transactionBody({ at: at(0), sub: 'sub_1', prices: ['pri_ai_monthly'], periodEnd: at(30) }));
    expect(entitlementFor(record, at(1))).toEqual({ tier: 'ai', until: at(31), reason: 'subscription' });
  });

  it('a renewal payment extends the period', () => {
    const record = apply(fresh(), created(), transactionBody({ at: at(30), sub: 'sub_01invented00000000000001', prices: ['pri_cloud_monthly'], periodEnd: at(60) }));
    expect(entitlementFor(record, at(45))).toEqual({ tier: 'cloud', until: at(61), reason: 'subscription' });
  });

  it('subscription.updated can change tier and period', () => {
    const record = apply(fresh(), created(), subscriptionBody({ type: 'subscription.updated', at: at(5), price: 'pri_ai_monthly', periodEnd: at(35) }));
    expect(entitlementFor(record, at(6))).toEqual({ tier: 'ai', until: at(36), reason: 'subscription' });
  });

  it('a paused subscription grants nothing', () => {
    const record = apply(fresh(), created(), subscriptionBody({ type: 'subscription.updated', at: at(5), status: 'paused' }));
    expect(entitlementFor(record, at(6))).toMatchObject({ tier: 'free' });
  });

  it('a pass grants 90 days', () => {
    const record = apply(fresh(), transactionBody({ at: at(0), prices: ['pri_cloud_pass'] }));
    expect(entitlementFor(record, at(89))).toEqual({ tier: 'cloud', until: at(90), reason: 'pass' });
    expect(entitlementFor(record, at(90))).toEqual({ tier: 'free', reason: 'expired' });
  });

  it('a pass does not renew: nothing extends it on its own', () => {
    const record = apply(fresh(), transactionBody({ at: at(0), prices: ['pri_ai_pass'] }));
    expect(entitlementFor(record, at(91)).tier).toBe('free');
    expect(record.subscriptions).toEqual({});
  });

  describe('idempotency', () => {
    it.each([
      ['pass', transactionBody({ id: 'evt_a', at: at(0), txn: 'txn_a', prices: ['pri_cloud_pass'] })],
      ['subscription payment', transactionBody({ id: 'evt_b', at: at(0), sub: 'sub_1', prices: ['pri_cloud_monthly'], periodEnd: at(30) })],
      ['subscription.created', subscriptionBody({ id: 'evt_c', type: 'subscription.created', at: at(0) })],
      ['subscription.canceled', subscriptionBody({ id: 'evt_d', type: 'subscription.canceled', at: at(0) })],
    ])('applying the same %s event twice changes nothing', (_name, body) => {
      const once = apply(fresh(), body);
      const twice = applyEvent(once, event(body));
      expect(twice).toBe(once);
      expect(twice).toEqual(once);
    });

    it('a replay of an earlier event after later ones changes nothing', () => {
      const first = subscriptionBody({ id: 'evt_1', type: 'subscription.created', at: at(0) });
      const second = subscriptionBody({ id: 'evt_2', type: 'subscription.updated', at: at(1), periodEnd: at(31) });
      const after = apply(fresh(), first, second);
      expect(applyEvent(after, event(first))).toBe(after);
    });

    it('two different events with the same timestamp resolve to the same state in either order', () => {
      const a = subscriptionBody({ id: 'evt_a', type: 'subscription.updated', at: at(1), periodEnd: at(31) });
      const b = subscriptionBody({ id: 'evt_b', type: 'subscription.updated', at: at(1), periodEnd: at(32) });
      expect(apply(fresh(), a, b)).toEqual(apply(fresh(), b, a));
    });
  });

  describe('out-of-order delivery', () => {
    it('an older subscription event after a newer one does not roll state back', () => {
      const newer = subscriptionBody({ type: 'subscription.updated', at: at(10), price: 'pri_ai_monthly', periodEnd: at(40) });
      const older = subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) });
      const record = apply(fresh(), newer, older);
      expect(record.subscriptions[SUB]).toMatchObject({ planId: 'ai-monthly', currentPeriodEnd: at(40) });
      expect(record.lastEventAt).toBe(normalizeTimestamp(at(10).toISOString()));
    });

    it('a cancellation is not undone by a delayed earlier update', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.canceled', at: at(20) }),
        subscriptionBody({ type: 'subscription.updated', at: at(15), periodEnd: at(45) }),
      );
      expect(record.subscriptions[SUB]?.status).toBe('canceled');
    });

    it('subscription.canceled arriving before subscription.created is superseded by the later cancel only', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.canceled', at: at(20) }),
        subscriptionBody({ type: 'subscription.created', at: at(0) }),
      );
      expect(record.subscriptions[SUB]?.status).toBe('canceled');
    });

    it('a late pass purchase is still granted, and stacks in purchase order', () => {
      const first = transactionBody({ at: at(0), txn: 'txn_1', prices: ['pri_cloud_pass'] });
      const second = transactionBody({ at: at(10), txn: 'txn_2', prices: ['pri_cloud_pass'] });
      expect(passEnd(apply(fresh(), second, first), 'cloud')).toEqual(at(180));
      expect(passEnd(apply(fresh(), first, second), 'cloud')).toEqual(at(180));
    });

    it('a pass event does not block an older subscription event from applying', () => {
      const record = apply(
        fresh(),
        transactionBody({ at: at(11), txn: 'txn_p', prices: ['pri_cloud_pass'] }),
        subscriptionBody({ type: 'subscription.created', at: at(10), periodEnd: at(40) }),
      );
      expect(record.subscriptions[SUB]?.currentPeriodEnd).toEqual(at(40));
      expect(record.passes).toHaveLength(1);
    });
  });

  describe('pass stacking', () => {
    it('buying a second pass while one is active extends from the current end', () => {
      const record = apply(
        fresh(),
        transactionBody({ at: at(0), txn: 'txn_1', prices: ['pri_cloud_pass'] }),
        transactionBody({ at: at(60), txn: 'txn_2', prices: ['pri_cloud_pass'] }),
      );
      expect(entitlementFor(record, at(100))).toEqual({ tier: 'cloud', until: at(180), reason: 'pass' });
    });

    it('buying after the pass expired starts from the purchase date', () => {
      const record = apply(
        fresh(),
        transactionBody({ at: at(0), txn: 'txn_1', prices: ['pri_cloud_pass'] }),
        transactionBody({ at: at(100), txn: 'txn_2', prices: ['pri_cloud_pass'] }),
      );
      expect(entitlementFor(record, at(95))).toMatchObject({ tier: 'free' });
      expect(entitlementFor(record, at(101))).toEqual({ tier: 'cloud', until: at(190), reason: 'pass' });
    });

    it('stacks three passes', () => {
      const record = apply(
        fresh(),
        transactionBody({ at: at(0), txn: 'txn_1', prices: ['pri_ai_pass'] }),
        transactionBody({ at: at(10), txn: 'txn_2', prices: ['pri_ai_pass'] }),
        transactionBody({ at: at(20), txn: 'txn_3', prices: ['pri_ai_pass'] }),
      );
      expect(passEnd(record, 'ai')).toEqual(at(270));
    });

    it('keeps tiers separate: an AI pass does not extend a Cloud pass', () => {
      const record = apply(
        fresh(),
        transactionBody({ at: at(0), txn: 'txn_1', prices: ['pri_cloud_pass'] }),
        transactionBody({ at: at(10), txn: 'txn_2', prices: ['pri_ai_pass'] }),
      );
      expect(passEnd(record, 'cloud')).toEqual(at(90));
      expect(passEnd(record, 'ai')).toEqual(at(100));
      expect(entitlementFor(record, at(95))).toEqual({ tier: 'ai', until: at(100), reason: 'pass' });
      expect(entitlementFor(record, at(50))).toEqual({ tier: 'ai', until: at(100), reason: 'pass' });
      expect(entitlementFor(record, at(105))).toMatchObject({ tier: 'free' });
    });
  });

  describe('past due and grace', () => {
    // Paddle's past_due payload already carries the new, unpaid billing period (30 to 60).
    const pastDue = () => apply(
      fresh(),
      subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
      subscriptionBody({ type: 'subscription.past_due', at: at(30), periodStart: at(30), periodEnd: at(60) }),
    );

    it('keeps access for 7 days from the start of the unpaid period', () => {
      expect(PAST_DUE_GRACE_DAYS).toBe(7);
      const record = pastDue();
      expect(entitlementFor(record, at(30))).toEqual({ tier: 'cloud', until: at(37), reason: 'subscription_grace' });
      expect(entitlementFor(record, at(36, DAY - 1000)).tier).toBe('cloud');
    });

    it('ends access when the grace runs out, not at the end of the unpaid period', () => {
      expect(entitlementFor(pastDue(), at(37))).toEqual({ tier: 'free', reason: 'expired' });
      expect(entitlementFor(pastDue(), at(45))).toEqual({ tier: 'free', reason: 'expired' });
    });

    it('measures the grace from the event when the payload has no billing period', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.past_due', at: at(31), periodEnd: null }),
      );
      expect(entitlementFor(record, at(37)).tier).toBe('cloud');
      expect(entitlementFor(record, at(38))).toMatchObject({ tier: 'free' });
    });

    it('a dunning run that ends in a cancel grants nothing for the unpaid month', () => {
      const record = apply(
        pastDue(),
        subscriptionBody({ type: 'subscription.canceled', at: at(60) }),
      );
      expect(record.subscriptions[SUB]).toMatchObject({ status: 'canceled', paidThrough: at(30) });
      expect(entitlementFor(record, at(61))).toEqual({ tier: 'free', reason: 'expired' });
    });

    it('a cancel after past_due still honours what was actually paid', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        transactionBody({ at: at(30), txn: 'txn_r1', sub: SUB, prices: ['pri_cloud_monthly'], periodStart: at(30), periodEnd: at(60) }),
        subscriptionBody({ type: 'subscription.past_due', at: at(60), periodStart: at(60), periodEnd: at(90) }),
        subscriptionBody({ type: 'subscription.canceled', at: at(90) }),
      );
      expect(record.subscriptions[SUB]?.paidThrough).toEqual(at(60));
      expect(entitlementFor(record, at(59))).toEqual({ tier: 'cloud', until: at(60), reason: 'subscription_ending' });
      expect(entitlementFor(record, at(65))).toMatchObject({ tier: 'free' });
    });

    it('recovers when a retry succeeds', () => {
      const record = apply(pastDue(), subscriptionBody({ type: 'subscription.updated', at: at(32), periodStart: at(30), periodEnd: at(60) }));
      expect(entitlementFor(record, at(40))).toEqual({ tier: 'cloud', until: at(61), reason: 'subscription' });
    });

    it('a retry payment keeps access to the end of the period it paid for, before the status event arrives', () => {
      const record = apply(pastDue(), transactionBody({ at: at(32), txn: 'txn_retry', sub: SUB, prices: ['pri_cloud_monthly'], periodStart: at(30), periodEnd: at(60) }));
      expect(entitlementFor(record, at(40))).toMatchObject({ tier: 'cloud', until: at(60) });
    });
  });

  describe('paid-through tracking', () => {
    it('is the latest period end of the subscription payments, in any arrival order', () => {
      const first = transactionBody({ at: at(0), txn: 'txn_1', sub: SUB, prices: ['pri_cloud_monthly'], periodEnd: at(30) });
      const second = transactionBody({ at: at(30), txn: 'txn_2', sub: SUB, prices: ['pri_cloud_monthly'], periodStart: at(30), periodEnd: at(60) });
      expect(apply(fresh(), first, second).subscriptions[SUB]?.paidThrough).toEqual(at(60));
      expect(apply(fresh(), second, first).subscriptions[SUB]?.paidThrough).toEqual(at(60));
    });

    it('starts from the initial period of subscription.created, and from a trial', () => {
      expect(apply(fresh(), subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) })).subscriptions[SUB]?.paidThrough).toEqual(at(30));
      expect(apply(fresh(), subscriptionBody({ type: 'subscription.trialing', at: at(0), periodEnd: at(14) })).subscriptions[SUB]?.paidThrough).toEqual(at(14));
    });

    it('never counts the unpaid period of a past_due event', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.past_due', at: at(30), periodStart: at(30), periodEnd: at(60) }),
      );
      expect(record.subscriptions[SUB]?.paidThrough).toEqual(at(30));
    });
  });

  describe('renewal leeway', () => {
    it('gives a paying subscription one day past the period end for a late renewal webhook', () => {
      expect(RENEWAL_LEEWAY_DAYS).toBe(1);
      const record = apply(fresh(), subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }));
      expect(entitlementFor(record, at(30, 1))).toEqual({ tier: 'cloud', until: at(31), reason: 'subscription' });
      expect(entitlementFor(record, at(31))).toEqual({ tier: 'free', reason: 'expired' });
    });

    it('applies to trialing subscriptions too', () => {
      const record = apply(fresh(), subscriptionBody({ type: 'subscription.trialing', at: at(0), periodEnd: at(14) }));
      expect(entitlementFor(record, at(14, 1))).toMatchObject({ tier: 'cloud', until: at(15) });
    });

    it('does not apply to a scheduled cancellation, where no renewal is coming', () => {
      const record = apply(fresh(), subscriptionBody({ type: 'subscription.updated', at: at(1), periodEnd: at(30), scheduledCancel: at(30) }));
      expect(entitlementFor(record, at(30, 1))).toMatchObject({ tier: 'free' });
    });

    it('is not extended again by a canceled subscription', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.canceled', at: at(10) }),
      );
      expect(entitlementFor(record, at(30, 1))).toMatchObject({ tier: 'free' });
    });
  });

  describe('cancellation', () => {
    it('a scheduled cancel keeps access until the period end', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.updated', at: at(10), periodEnd: at(30), scheduledCancel: at(30) }),
      );
      expect(entitlementFor(record, at(20))).toEqual({ tier: 'cloud', until: at(30), reason: 'subscription_ending' });
    });

    it('subscription.canceled keeps the already-paid period, even though Paddle nulls the period in that event', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.canceled', at: at(10) }),
      );
      expect(record.subscriptions[SUB]).toMatchObject({ status: 'canceled', paidThrough: at(30), cancelAt: null });
      expect(entitlementFor(record, at(20))).toEqual({ tier: 'cloud', until: at(30), reason: 'subscription_ending' });
      expect(entitlementFor(record, at(30, 1))).toMatchObject({ tier: 'free', reason: 'expired' });
    });

    it('a cancel with nothing known about the period ends access at the cancel time', () => {
      const record = apply(fresh(), subscriptionBody({ type: 'subscription.canceled', at: at(10) }));
      expect(entitlementFor(record, at(10, 1))).toMatchObject({ tier: 'free' });
    });

    it('a payment after a cancel does not revive the subscription', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.canceled', at: at(10) }),
        transactionBody({ at: at(11), sub: 'sub_01invented00000000000001', prices: ['pri_cloud_monthly'], periodEnd: at(30) }),
      );
      expect(record.subscriptions[SUB]?.status).toBe('canceled');
    });
  });

  describe('overlap', () => {
    it('the higher tier wins when a pass overlaps a subscription', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        transactionBody({ at: at(5), txn: 'txn_1', prices: ['pri_ai_pass'] }),
      );
      expect(entitlementFor(record, at(10))).toEqual({ tier: 'ai', until: at(95), reason: 'pass' });
    });

    it('falls back to the lower tier when the higher grant ends first', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), price: 'pri_cloud_monthly', periodEnd: at(200) }),
        transactionBody({ at: at(5), txn: 'txn_1', prices: ['pri_ai_pass'] }),
      );
      expect(entitlementFor(record, at(100))).toEqual({ tier: 'cloud', until: at(201), reason: 'subscription' });
    });

    it('prefers the longer grant within the same tier', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        transactionBody({ at: at(5), txn: 'txn_1', prices: ['pri_cloud_pass'] }),
      );
      expect(entitlementFor(record, at(10))).toEqual({ tier: 'cloud', until: at(95), reason: 'pass' });
    });

    it('a pass still counts after the subscription is canceled and lapses', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.canceled', at: at(10) }),
        transactionBody({ at: at(12), txn: 'txn_1', prices: ['pri_cloud_pass'] }),
      );
      expect(entitlementFor(record, at(40))).toEqual({ tier: 'cloud', until: at(102), reason: 'pass' });
    });
  });

  describe('several subscriptions', () => {
    const SUB_A = 'sub_01inventedA0000000000001';
    const SUB_B = 'sub_01inventedB0000000000001';
    const both = () => apply(
      fresh(),
      subscriptionBody({ type: 'subscription.created', at: at(0), sub: SUB_A, price: 'pri_cloud_monthly', periodEnd: at(30) }),
      subscriptionBody({ type: 'subscription.created', at: at(1), sub: SUB_B, price: 'pri_ai_monthly', periodEnd: at(20) }),
    );

    it('keeps one state per subscription id; an event for A never overwrites B', () => {
      const record = both();
      expect(Object.keys(record.subscriptions).sort()).toEqual([SUB_A, SUB_B]);
      expect(record.subscriptions[SUB_A]).toMatchObject({ planId: 'cloud-monthly', currentPeriodEnd: at(30) });
      expect(record.subscriptions[SUB_B]).toMatchObject({ planId: 'ai-monthly', currentPeriodEnd: at(20) });
    });

    it('grants the highest tier across live subscriptions, then falls back to the other', () => {
      const record = both();
      expect(entitlementFor(record, at(10))).toEqual({ tier: 'ai', until: at(21), reason: 'subscription' });
      expect(entitlementFor(record, at(25))).toEqual({ tier: 'cloud', until: at(31), reason: 'subscription' });
    });

    it('orders events per subscription: a late event for B is not dropped because A is newer', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.updated', at: at(10), sub: SUB_A, periodEnd: at(40) }),
        subscriptionBody({ type: 'subscription.created', at: at(2), sub: SUB_B, price: 'pri_ai_monthly', periodEnd: at(32) }),
      );
      expect(record.subscriptions[SUB_B]).toMatchObject({ planId: 'ai-monthly', currentPeriodEnd: at(32) });
      expect(record.subscriptions[SUB_A]).toMatchObject({ currentPeriodEnd: at(40) });
    });

    it('canceling one subscription leaves the other untouched', () => {
      const record = apply(both(), subscriptionBody({ type: 'subscription.canceled', at: at(5), sub: SUB_B }));
      expect(record.subscriptions[SUB_A]?.status).toBe('active');
      expect(record.subscriptions[SUB_B]?.status).toBe('canceled');
      expect(entitlementFor(record, at(10))).toEqual({ tier: 'cloud', until: at(31), reason: 'subscription' });
    });

    it('a payment for A does not touch B', () => {
      const record = apply(both(), transactionBody({ at: at(30), txn: 'txn_a2', sub: SUB_A, prices: ['pri_cloud_monthly'], periodStart: at(30), periodEnd: at(60) }));
      expect(record.subscriptions[SUB_A]?.paidThrough).toEqual(at(60));
      expect(record.subscriptions[SUB_B]?.paidThrough).toEqual(at(20));
    });
  });

  describe('multi-plan payloads', () => {
    it('a transaction with two subscription prices grants the highest tier whatever the item order', () => {
      const one = apply(fresh(), transactionBody({ id: 'evt_mp', at: at(0), sub: SUB, prices: ['pri_cloud_monthly', 'pri_ai_monthly'], periodEnd: at(30) }));
      const other = apply(fresh(), transactionBody({ id: 'evt_mp', at: at(0), sub: SUB, prices: ['pri_ai_monthly', 'pri_cloud_monthly'], periodEnd: at(30) }));
      expect(one.subscriptions[SUB]).toMatchObject({ planId: 'ai-monthly', tier: 'ai' });
      expect(other).toEqual(one);
    });

    it('a subscription event with two prices picks the highest tier whatever the item order', () => {
      const one = event(subscriptionBody({ type: 'subscription.created', at: at(0), price: ['pri_cloud_monthly', 'pri_ai_monthly'] }));
      const other = event(subscriptionBody({ type: 'subscription.created', at: at(0), id: one.id, price: ['pri_ai_monthly', 'pri_cloud_monthly'] }));
      expect(one).toMatchObject({ planId: 'ai-monthly' });
      expect(other).toMatchObject({ planId: 'ai-monthly' });
    });
  });

  describe('paused subscriptions', () => {
    it('grant nothing from the pause time, and resume restores access', () => {
      const paused = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
        subscriptionBody({ type: 'subscription.paused', at: at(5) }),
      );
      expect(paused.subscriptions[SUB]).toMatchObject({ status: 'paused', pausedAt: at(5) });
      expect(entitlementFor(paused, at(4)).tier).toBe('cloud');
      expect(entitlementFor(paused, at(5, 1))).toMatchObject({ tier: 'free' });
      const resumed = apply(paused, subscriptionBody({ type: 'subscription.resumed', at: at(10), periodStart: at(10), periodEnd: at(40) }));
      expect(entitlementFor(resumed, at(11))).toMatchObject({ tier: 'cloud', until: at(41) });
    });
  });

  describe('timestamp ordering', () => {
    it('normalises microsecond timestamps to fixed-width UTC strings', () => {
      expect(normalizeTimestamp('2024-04-12T10:18:49.621022Z')).toBe('2024-04-12T10:18:49.621022Z');
      expect(normalizeTimestamp('2024-04-12T10:18:49Z')).toBe('2024-04-12T10:18:49.000000Z');
      expect(normalizeTimestamp('2024-04-12T10:18:49.6Z')).toBe('2024-04-12T10:18:49.600000Z');
      expect(normalizeTimestamp('2024-04-12T12:18:49.5+02:00')).toBe('2024-04-12T10:18:49.500000Z');
      expect(normalizeTimestamp('yesterday')).toBeNull();
      expect(tsToDate('2024-04-12T10:18:49.621022Z').getTime()).toBe(Date.parse('2024-04-12T10:18:49.621Z'));
      expect(isNewer('2026-12-01T10:00:00.000002Z', 'a', '2026-12-01T10:00:00.000001Z', 'z')).toBe(true);
    });

    it('orders events that differ only below the millisecond by time, not by event id', () => {
      const newer = subscriptionBody({ id: 'evt_a', type: 'subscription.updated', at: at(1), occurredAt: '2026-12-02T10:00:00.000002Z', periodEnd: at(31) });
      const older = subscriptionBody({ id: 'evt_z', type: 'subscription.updated', at: at(1), occurredAt: '2026-12-02T10:00:00.000001Z', periodEnd: at(32) });
      expect(apply(fresh(), newer, older).subscriptions[SUB]?.currentPeriodEnd).toEqual(at(31));
      expect(apply(fresh(), older, newer).subscriptions[SUB]?.currentPeriodEnd).toEqual(at(31));
    });

    it('a stale event does not overwrite the Paddle customer id', () => {
      const newer = subscriptionBody({ type: 'subscription.updated', at: at(10), customerId: 'ctm_new' });
      const older = subscriptionBody({ type: 'subscription.created', at: at(0), customerId: 'ctm_old' });
      expect(apply(fresh(), newer, older).paddleCustomerId).toBe('ctm_new');
      expect(apply(fresh(), older, newer).paddleCustomerId).toBe('ctm_new');
    });

    it('a stale event still fills in a customer id that is missing', () => {
      const noCustomer = { ...fresh(), paddleCustomerId: null, lastEventAt: normalizeTimestamp(at(10).toISOString()), lastEventId: 'evt_x' };
      expect(apply(noCustomer, subscriptionBody({ type: 'subscription.created', at: at(0), customerId: 'ctm_old' })).paddleCustomerId).toBe('ctm_old');
    });
  });

  describe('unknown subscription status', () => {
    it('is accepted, grants nothing, and is remembered as unknown', () => {
      const body = subscriptionBody({ type: 'subscription.updated', at: at(1), status: 'frozen' });
      expect(event(body)).toMatchObject({ status: 'unknown', rawStatus: 'frozen' });
      const record = apply(fresh(), subscriptionBody({ type: 'subscription.created', at: at(0) }), body);
      expect(record.subscriptions[SUB]?.status).toBe('unknown');
      expect(entitlementFor(record, at(2))).toMatchObject({ tier: 'free' });
    });
  });

  describe('refunds and chargebacks', () => {
    const pass = (txn = 'txn_p1', day = 0) => transactionBody({ at: at(day), txn, prices: ['pri_cloud_pass'] });
    const refund = (o: Parameters<typeof adjustmentBody>[0]) => adjustmentBody({ txn: 'txn_p1', ...o });

    it('a full approved refund revokes the pass of that transaction', () => {
      const record = apply(fresh(), pass(), refund({ at: at(5), action: 'refund', kind: 'full' }));
      expect(record.passes[0]?.revokedAt).toEqual(at(5));
      expect(entitlementFor(record, at(6))).toEqual({ tier: 'free', reason: 'expired' });
    });

    it('a full approved chargeback revokes it too', () => {
      const record = apply(fresh(), pass(), refund({ at: at(5), action: 'chargeback', kind: 'full' }));
      expect(entitlementFor(record, at(6)).tier).toBe('free');
    });

    it('a partial refund keeps access (owner policy)', () => {
      const body = refund({ at: at(5), action: 'refund', kind: 'partial' });
      expect(parseEvent(body, ENV)).toMatchObject({ kind: 'ignored', reason: 'partial_adjustment' });
      expect(entitlementFor(apply(fresh(), pass()), at(6)).tier).toBe('cloud');
    });

    it('a refund waiting for approval revokes nothing until adjustment.updated approves it', () => {
      const pending = refund({ at: at(5), status: 'pending_approval' });
      const approved = refund({ type: 'adjustment.updated', at: at(6), status: 'approved' });
      const waiting = apply(fresh(), pass(), pending);
      expect(entitlementFor(waiting, at(5, 1)).tier).toBe('cloud');
      const done = apply(waiting, approved);
      expect(done.passes[0]?.revokedAt).toEqual(at(6));
      expect(entitlementFor(done, at(7)).tier).toBe('free');
    });

    it('a rejected refund keeps access, even if its approval event arrives first', () => {
      const pending = refund({ at: at(5), status: 'pending_approval' });
      const rejected = refund({ type: 'adjustment.updated', at: at(6), status: 'rejected' });
      expect(entitlementFor(apply(fresh(), pass(), pending, rejected), at(7)).tier).toBe('cloud');
      expect(entitlementFor(apply(fresh(), pass(), rejected, pending), at(7)).tier).toBe('cloud');
    });

    it('chargeback_reverse restores the pass, in either arrival order', () => {
      const chargeback = refund({ adjustment: 'adj_cb', at: at(5), action: 'chargeback' });
      const reversal = refund({ adjustment: 'adj_rev', at: at(8), action: 'chargeback_reverse' });
      const restored = apply(fresh(), pass(), chargeback, reversal);
      expect(restored.passes[0]?.revokedAt).toBeNull();
      expect(entitlementFor(restored, at(9)).tier).toBe('cloud');
      expect(apply(fresh(), pass(), reversal, chargeback)).toEqual(restored);
    });

    it('a chargeback whose adjustment is later marked reversed no longer revokes', () => {
      const chargeback = refund({ adjustment: 'adj_cb', at: at(5), action: 'chargeback' });
      const reversed = refund({ type: 'adjustment.updated', adjustment: 'adj_cb', at: at(8), action: 'chargeback', status: 'reversed' });
      expect(entitlementFor(apply(fresh(), pass(), chargeback, reversed), at(9)).tier).toBe('cloud');
    });

    it('an adjustment that arrives before its transaction still revokes the pass', () => {
      const adjustment = refund({ at: at(5) });
      const early = apply(fresh(), adjustment, pass());
      expect(early.passes[0]?.revokedAt).toEqual(at(5));
      expect(entitlementFor(early, at(6)).tier).toBe('free');
      expect(apply(fresh(), pass(), adjustment)).toEqual(early);
    });

    it('revokes only the refunded pass and re-derives the stack from the rest', () => {
      const record = apply(fresh(), pass('txn_p1', 0), pass('txn_p2', 10), refund({ at: at(20), txn: 'txn_p1' }));
      expect(entitlementFor(record, at(95))).toEqual({ tier: 'cloud', until: at(100), reason: 'pass' });
      expect(passEnd(record, 'cloud')).toEqual(at(100));
      const other = apply(fresh(), pass('txn_p1', 0), pass('txn_p2', 10), refund({ at: at(20), txn: 'txn_p2' }));
      expect(passEnd(other, 'cloud')).toEqual(at(90));
    });

    it('is idempotent: a replayed adjustment changes nothing', () => {
      const adjustment = refund({ at: at(5) });
      const once = apply(fresh(), pass(), adjustment);
      expect(applyEvent(once, event(adjustment))).toBe(once);
      expect(applyEvent(once, event(pass()))).toBe(once);
    });

    describe('subscription payments', () => {
      const SUB_TXN = 'txn_s1';
      // Bodies are built once so a test that applies the same events in two orders compares equal event ids.
      const first = () => transactionBody({ id: 'evt_s1', at: at(0), txn: SUB_TXN, sub: SUB, prices: ['pri_cloud_monthly'], periodEnd: at(30) });
      const created = () => subscriptionBody({ id: 'evt_sc', type: 'subscription.created', at: at(0), periodEnd: at(30) });
      const subRefund = (o: Partial<Parameters<typeof adjustmentBody>[0]> = {}) => adjustmentBody({ id: 'evt_sr', at: at(5), txn: SUB_TXN, sub: SUB, ...o });

      it('a full refund ends the subscription paid-through at the adjustment time', () => {
        const record = apply(fresh(), created(), first(), subRefund());
        expect(record.subscriptions[SUB]?.refundedAt).toEqual(at(5));
        expect(entitlementFor(record, at(4)).tier).toBe('cloud');
        expect(entitlementFor(record, at(5, 1))).toMatchObject({ tier: 'free' });
      });

      it('a partial refund keeps the subscription', () => {
        const record = apply(fresh(), created(), first());
        expect(parseEvent(subRefund({ kind: 'partial' }), ENV)).toMatchObject({ kind: 'ignored' });
        expect(entitlementFor(record, at(6)).tier).toBe('cloud');
      });

      it('works when the adjustment arrives before the payment', () => {
        const record = apply(fresh(), created(), subRefund(), first());
        expect(entitlementFor(record, at(6))).toMatchObject({ tier: 'free' });
        expect(apply(fresh(), created(), first(), subRefund())).toEqual(record);
      });

      it('a later renewal pays again and restores access', () => {
        const renewal = transactionBody({ id: 'evt_s2', at: at(30), txn: 'txn_s2', sub: SUB, prices: ['pri_cloud_monthly'], periodStart: at(30), periodEnd: at(60) });
        const record = apply(fresh(), created(), first(), subRefund(), renewal);
        expect(entitlementFor(record, at(40))).toMatchObject({ tier: 'cloud', until: at(61) });
        expect(apply(fresh(), created(), first(), renewal, subRefund())).toEqual(record);
      });

      it('chargeback_reverse restores the subscription', () => {
        const record = apply(
          fresh(), created(), first(),
          subRefund({ adjustment: 'adj_cb', action: 'chargeback' }),
          subRefund({ adjustment: 'adj_rev', action: 'chargeback_reverse', at: at(8) }),
        );
        expect(record.subscriptions[SUB]?.refundedAt).toBeNull();
        expect(entitlementFor(record, at(9)).tier).toBe('cloud');
      });

      it('does not touch a different subscription', () => {
        const OTHER = 'sub_01inventedOther00000001';
        const record = apply(
          fresh(), created(), first(),
          subscriptionBody({ type: 'subscription.created', at: at(1), sub: OTHER, price: 'pri_ai_monthly', periodEnd: at(30) }),
          subRefund(),
        );
        expect(entitlementFor(record, at(6))).toMatchObject({ tier: 'ai' });
      });
    });
  });

  it('a user with no record is on the free tier', () => {
    expect(entitlementFor(null, at(0))).toEqual({ tier: 'free', reason: 'none' });
    expect(entitlementFor(fresh(), at(0))).toEqual({ tier: 'free', reason: 'none' });
  });
});

describe('handleWebhook', () => {
  /** In-memory stand-in for the database layer: `update` is serialised per user, like `SELECT … FOR UPDATE`. */
  class MemoryStore implements BillingStore {
    records = new Map<string, BillingRecord>();
    writes: string[] = [];
    updates = 0;
    failUpdate = false;
    private tails = new Map<string, Promise<void>>();

    async update(userId: string, fn: (record: BillingRecord) => BillingRecord) {
      const previous = this.tails.get(userId) ?? Promise.resolve();
      let release!: () => void;
      this.tails.set(userId, previous.then(() => new Promise<void>((resolve) => (release = resolve))));
      await previous;
      try {
        this.updates += 1;
        if (this.failUpdate) throw new Error('database down');
        const before = this.records.get(userId) ?? emptyRecord(userId);
        // Yield while holding the lock: a separate load and save would interleave here and lose a write.
        await new Promise((resolve) => setTimeout(resolve, 1));
        const after = fn(before);
        if (after !== before) {
          this.records.set(userId, after);
          this.writes.push(userId);
        }
      } finally {
        release();
      }
    }

    async findUserId(ref: { transactionId: string | null; subscriptionId: string | null }) {
      for (const [userId, record] of this.records) {
        if (ref.transactionId && record.passes.some((p) => p.transactionId === ref.transactionId)) return userId;
        if (ref.subscriptionId && record.subscriptions[ref.subscriptionId]) return userId;
      }
      return null;
    }
  }

  const now = at(1);
  const send = (store: BillingStore, body: string, header: string | null = sign(body, now), config = CONFIG) =>
    handleWebhook(body, new Headers(header === null ? {} : { 'Paddle-Signature': header }), store, now, config);

  it('verifies, applies and saves a pass purchase', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ id: 'evt_pass', at: at(1), prices: ['pri_cloud_pass'] });
    expect(await send(store, body)).toEqual({ status: 200, outcome: 'applied' });
    expect(store.writes).toEqual(['user_1']);
    expect(entitlementFor(store.records.get('user_1') ?? null, now)).toMatchObject({ tier: 'cloud', reason: 'pass' });
  });

  it('answers 200 to a redelivery without writing again', async () => {
    const store = new MemoryStore();
    const body = subscriptionBody({ type: 'subscription.created', at: at(1) });
    await send(store, body);
    expect(await send(store, body)).toEqual({ status: 200, outcome: 'unchanged' });
    expect(store.writes).toHaveLength(1);
  });

  it('dedupes by event content, not by remembering event ids: a replayed old event after newer ones is a no-op', async () => {
    const store = new MemoryStore();
    const first = subscriptionBody({ id: 'evt_1', type: 'subscription.created', at: at(1) });
    const second = subscriptionBody({ id: 'evt_2', type: 'subscription.updated', at: at(2), periodEnd: at(31) });
    await send(store, first);
    await send(store, second);
    expect(await send(store, first)).toEqual({ status: 200, outcome: 'unchanged' });
    expect(store.writes).toHaveLength(2);
  });

  it('runs the whole read-modify-write inside one store update, so concurrent events for a user are both kept', async () => {
    const store = new MemoryStore();
    const created = subscriptionBody({ type: 'subscription.created', at: at(1) });
    const pass = transactionBody({ at: at(1), txn: 'txn_p', prices: ['pri_ai_pass'] });
    const results = await Promise.all([send(store, created), send(store, pass)]);
    expect(results.map((r) => r.outcome)).toEqual(['applied', 'applied']);
    const record = store.records.get('user_1');
    expect(record?.subscriptions[SUB]).toBeDefined();
    expect(record?.passes).toHaveLength(1);
    expect(store.updates).toBe(2);
  });

  it('keeps users apart', async () => {
    const store = new MemoryStore();
    await send(store, transactionBody({ at: at(1), txn: 'txn_a', prices: ['pri_cloud_pass'], userId: 'user_a' }));
    await send(store, transactionBody({ at: at(1), txn: 'txn_b', prices: ['pri_ai_pass'], userId: 'user_b' }));
    expect(store.records.get('user_a')?.passes).toHaveLength(1);
    expect(store.records.get('user_b')?.passes[0]?.tier).toBe('ai');
  });

  it('answers 400 to a bad, missing or expired signature and touches nothing', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ at: at(1), prices: ['pri_cloud_pass'] });
    expect(await send(store, body, sign(body, now, 'wrong'))).toMatchObject({ status: 400, outcome: 'bad_signature', detail: 'mismatch' });
    expect(await send(store, body, null)).toMatchObject({ status: 400, outcome: 'bad_signature', detail: 'missing' });
    expect(await send(store, body, sign(body, new Date(now.getTime() - 6 * 60_000)))).toMatchObject({ status: 400, detail: 'expired' });
    expect(store.updates).toBe(0);
  });

  it('answers 400 to a validly signed but malformed payload', async () => {
    const store = new MemoryStore();
    const body = JSON.stringify({ event_id: 'e', event_type: 'subscription.created', occurred_at: at(1).toISOString(), data: { id: 1 } });
    expect(await send(store, body)).toMatchObject({ status: 400, outcome: 'bad_payload' });
    const noUser = transactionBody({ at: at(1), prices: ['pri_cloud_pass'], userId: null });
    expect(await send(store, noUser)).toMatchObject({ status: 400, outcome: 'bad_payload', detail: expect.stringContaining('user_id') });
    expect(store.updates).toBe(0);
  });

  it('answers 200 to events we do not handle, without touching the store', async () => {
    const store = new MemoryStore();
    const body = JSON.stringify({ event_id: 'evt_x', event_type: 'customer.updated', occurred_at: at(1).toISOString(), data: { id: 'ctm_1' } });
    expect(await send(store, body)).toEqual({ status: 200, outcome: 'ignored', detail: 'customer.updated: unsupported_event_type' });
    expect(store.updates).toBe(0);
  });

  it('answers 500 when the store fails, so Paddle retries, and recovers on the retry', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ at: at(1), prices: ['pri_cloud_pass'] });
    store.failUpdate = true;
    expect(await send(store, body)).toEqual({ status: 500, outcome: 'store_failed', detail: 'database down' });
    expect(store.records.size).toBe(0);
    store.failUpdate = false;
    expect((await send(store, body)).status).toBe(200);
    expect(store.records.get('user_1')?.passes).toHaveLength(1);
  });

  it('answers 500 when the secret is not configured', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ at: at(1), prices: ['pri_cloud_pass'] });
    expect(await send(store, body, sign(body, now), { secret: '', env: ENV })).toMatchObject({ status: 500, outcome: 'not_configured' });
  });

  it('accepts an unknown subscription status with 200 and reports it, instead of making Paddle retry', async () => {
    const store = new MemoryStore();
    const body = subscriptionBody({ type: 'subscription.updated', at: at(1), status: 'frozen' });
    expect(await send(store, body)).toEqual({ status: 200, outcome: 'unknown_status', detail: 'subscription sub_01invented00000000000001 has unknown status "frozen"; no access granted' });
    expect(entitlementFor(store.records.get('user_1') ?? null, now)).toMatchObject({ tier: 'free' });
  });

  describe('adjustments', () => {
    const purchase = (store: BillingStore) => send(store, transactionBody({ at: at(1), txn: 'txn_p1', prices: ['pri_cloud_pass'] }));

    it('finds the user through the transaction, since adjustments carry no custom_data', async () => {
      const store = new MemoryStore();
      await purchase(store);
      const refund = adjustmentBody({ at: at(1, 5000), txn: 'txn_p1' });
      expect(await send(store, refund)).toEqual({ status: 200, outcome: 'applied' });
      expect(entitlementFor(store.records.get('user_1') ?? null, at(2))).toMatchObject({ tier: 'free' });
    });

    it('finds the user through the subscription id', async () => {
      const store = new MemoryStore();
      await send(store, subscriptionBody({ type: 'subscription.created', at: at(1) }));
      expect(await send(store, adjustmentBody({ at: at(1, 5000), txn: 'txn_unseen', sub: SUB }))).toEqual({ status: 200, outcome: 'applied' });
      expect(store.records.get('user_1')?.subscriptions[SUB]?.refundedAt).toEqual(at(1, 5000));
    });

    it('asks Paddle to retry when the user cannot be found yet, so an adjustment ahead of its transaction is not lost', async () => {
      const store = new MemoryStore();
      const refund = adjustmentBody({ at: at(1, 5000), txn: 'txn_p1' });
      expect(await send(store, refund)).toMatchObject({ status: 500, outcome: 'unresolved' });
      await purchase(store);
      expect(await send(store, refund)).toEqual({ status: 200, outcome: 'applied' });
      expect(entitlementFor(store.records.get('user_1') ?? null, at(2)).tier).toBe('free');
    });

    it('answers 200 to a partial refund without touching the store', async () => {
      const store = new MemoryStore();
      await purchase(store);
      const before = store.updates;
      expect(await send(store, adjustmentBody({ at: at(1, 5000), txn: 'txn_p1', kind: 'partial' }))).toMatchObject({ status: 200, outcome: 'ignored' });
      expect(store.updates).toBe(before);
    });

    it('a replayed adjustment is unchanged', async () => {
      const store = new MemoryStore();
      await purchase(store);
      const refund = adjustmentBody({ at: at(1, 5000), txn: 'txn_p1' });
      await send(store, refund);
      expect(await send(store, refund)).toEqual({ status: 200, outcome: 'unchanged' });
    });
  });
});
