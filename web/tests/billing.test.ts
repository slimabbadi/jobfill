import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyEvent, emptyRecord, entitlementFor, passEnd, PAST_DUE_GRACE_DAYS, type BillingRecord } from '@/lib/billing/entitlements';
import { parseEvent, type BillingEvent } from '@/lib/billing/events';
import { PLANS, planForPriceId } from '@/lib/billing/plans';
import { handleWebhook, type BillingStore, type WebhookConfig } from '@/lib/billing/store';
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

/** Payload shapes follow Paddle's documented notification examples; every id and value is invented. */
function transactionBody(o: { id?: string; at: Date; txn?: string; sub?: string | null; prices: string[]; userId?: string | null; periodEnd?: Date }) {
  return JSON.stringify({
    event_id: o.id ?? eventId(),
    event_type: 'transaction.completed',
    occurred_at: o.at.toISOString(),
    notification_id: 'ntf_01invented0000000000000000',
    data: {
      id: o.txn ?? 'txn_01invented00000000000001',
      status: 'completed',
      customer_id: 'ctm_01invented00000000000001',
      subscription_id: o.sub ?? null,
      origin: o.sub ? 'subscription_recurring' : 'web',
      custom_data: o.userId === null ? null : { user_id: o.userId ?? 'user_1' },
      billing_period: o.periodEnd ? { starts_at: o.at.toISOString(), ends_at: o.periodEnd.toISOString() } : null,
      items: items(...o.prices).map((item) => ({ ...item, quantity: 1 })),
    },
  });
}

function subscriptionBody(o: {
  type: 'subscription.created' | 'subscription.updated' | 'subscription.canceled' | 'subscription.past_due';
  at: Date;
  id?: string;
  sub?: string;
  status?: string;
  price?: string;
  periodEnd?: Date | null;
  scheduledCancel?: Date;
  userId?: string | null;
}) {
  const status = o.status ?? (o.type === 'subscription.canceled' ? 'canceled' : o.type === 'subscription.past_due' ? 'past_due' : 'active');
  return JSON.stringify({
    event_id: o.id ?? eventId(),
    event_type: o.type,
    occurred_at: o.at.toISOString(),
    notification_id: 'ntf_01invented0000000000000001',
    data: {
      id: o.sub ?? 'sub_01invented00000000000001',
      status,
      customer_id: 'ctm_01invented00000000000001',
      custom_data: o.userId === null ? null : { user_id: o.userId ?? 'user_1' },
      collection_mode: 'automatic',
      canceled_at: o.type === 'subscription.canceled' ? o.at.toISOString() : null,
      current_billing_period: o.periodEnd === null || o.type === 'subscription.canceled' && o.periodEnd === undefined
        ? null
        : { starts_at: at(0).toISOString(), ends_at: (o.periodEnd ?? at(30)).toISOString() },
      scheduled_change: o.scheduledCancel ? { action: 'cancel', effective_at: o.scheduledCancel.toISOString(), resume_at: null } : null,
      items: items(o.price ?? 'pri_cloud_monthly').map((item) => ({ ...item, status: 'active', quantity: 1 })),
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

  it.each(['subscription.created', 'subscription.updated', 'subscription.canceled', 'subscription.past_due'] as const)('reads %s', (type) => {
    const e = event(subscriptionBody({ type, at: at(1), periodEnd: type === 'subscription.canceled' ? undefined : at(30) }));
    expect(e).toMatchObject({ type, subscriptionId: 'sub_01invented00000000000001', planId: 'cloud-monthly', userId: 'user_1' });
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
    expect(record).toMatchObject({ paddleCustomerId: 'ctm_01invented00000000000001', subscription: { id: 'sub_01invented00000000000001', status: 'active', tier: 'cloud' } });
    expect(entitlementFor(record, at(10))).toEqual({ tier: 'cloud', until: at(30), reason: 'subscription' });
    expect(entitlementFor(record, at(30, 1))).toEqual({ tier: 'free', reason: 'expired' });
  });

  it('the first subscription payment grants access even if subscription.created is lost', () => {
    const record = apply(fresh(), transactionBody({ at: at(0), sub: 'sub_1', prices: ['pri_ai_monthly'], periodEnd: at(30) }));
    expect(entitlementFor(record, at(1))).toEqual({ tier: 'ai', until: at(30), reason: 'subscription' });
  });

  it('a renewal payment extends the period', () => {
    const record = apply(fresh(), created(), transactionBody({ at: at(30), sub: 'sub_01invented00000000000001', prices: ['pri_cloud_monthly'], periodEnd: at(60) }));
    expect(entitlementFor(record, at(45))).toEqual({ tier: 'cloud', until: at(60), reason: 'subscription' });
  });

  it('subscription.updated can change tier and period', () => {
    const record = apply(fresh(), created(), subscriptionBody({ type: 'subscription.updated', at: at(5), price: 'pri_ai_monthly', periodEnd: at(35) }));
    expect(entitlementFor(record, at(6))).toEqual({ tier: 'ai', until: at(35), reason: 'subscription' });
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
    expect(record.subscription).toBeNull();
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
      expect(record.subscription).toMatchObject({ planId: 'ai-monthly', currentPeriodEnd: at(40) });
      expect(record.lastEventAt).toEqual(at(10));
    });

    it('a cancellation is not undone by a delayed earlier update', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.canceled', at: at(20) }),
        subscriptionBody({ type: 'subscription.updated', at: at(15), periodEnd: at(45) }),
      );
      expect(record.subscription?.status).toBe('canceled');
    });

    it('subscription.canceled arriving before subscription.created is superseded by the later cancel only', () => {
      const record = apply(
        fresh(),
        subscriptionBody({ type: 'subscription.canceled', at: at(20) }),
        subscriptionBody({ type: 'subscription.created', at: at(0) }),
      );
      expect(record.subscription?.status).toBe('canceled');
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
      expect(record.subscription?.currentPeriodEnd).toEqual(at(40));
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
    const pastDue = () => apply(
      fresh(),
      subscriptionBody({ type: 'subscription.created', at: at(0), periodEnd: at(30) }),
      subscriptionBody({ type: 'subscription.past_due', at: at(30), periodEnd: at(30) }),
    );

    it('keeps access for 7 days after the period end', () => {
      expect(PAST_DUE_GRACE_DAYS).toBe(7);
      const record = pastDue();
      expect(entitlementFor(record, at(30))).toEqual({ tier: 'cloud', until: at(37), reason: 'subscription_grace' });
      expect(entitlementFor(record, at(36, DAY - 1000)).tier).toBe('cloud');
    });

    it('ends access when the grace runs out', () => {
      expect(entitlementFor(pastDue(), at(37))).toEqual({ tier: 'free', reason: 'expired' });
    });

    it('recovers when a retry succeeds', () => {
      const record = apply(pastDue(), subscriptionBody({ type: 'subscription.updated', at: at(32), periodEnd: at(60) }));
      expect(entitlementFor(record, at(40))).toEqual({ tier: 'cloud', until: at(60), reason: 'subscription' });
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
      expect(record.subscription).toMatchObject({ status: 'canceled', currentPeriodEnd: at(30), cancelAt: null });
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
      expect(record.subscription?.status).toBe('canceled');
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
      expect(entitlementFor(record, at(100))).toEqual({ tier: 'cloud', until: at(200), reason: 'subscription' });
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

  it('a user with no record is on the free tier', () => {
    expect(entitlementFor(null, at(0))).toEqual({ tier: 'free', reason: 'none' });
    expect(entitlementFor(fresh(), at(0))).toEqual({ tier: 'free', reason: 'none' });
  });
});

describe('handleWebhook', () => {
  class MemoryStore implements BillingStore {
    records = new Map<string, BillingRecord>();
    saves: { userId: string; eventId: string }[] = [];
    failLoad = false;
    failSave = false;
    async load(userId: string) {
      if (this.failLoad) throw new Error('database down');
      return this.records.get(userId) ?? null;
    }
    async save(userId: string, record: BillingRecord, eventId: string) {
      if (this.failSave) throw new Error('write failed');
      this.records.set(userId, record);
      this.saves.push({ userId, eventId });
    }
  }

  const now = at(1);
  const send = (store: BillingStore, body: string, header: string | null = sign(body, now), config = CONFIG) =>
    handleWebhook(body, new Headers(header === null ? {} : { 'Paddle-Signature': header }), store, now, config);

  it('verifies, applies and saves a pass purchase', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ id: 'evt_pass', at: at(1), prices: ['pri_cloud_pass'] });
    expect(await send(store, body)).toEqual({ status: 200, outcome: 'applied' });
    expect(store.saves).toEqual([{ userId: 'user_1', eventId: 'evt_pass' }]);
    expect(entitlementFor(store.records.get('user_1') ?? null, now)).toMatchObject({ tier: 'cloud', reason: 'pass' });
  });

  it('answers 200 to a redelivery without writing again', async () => {
    const store = new MemoryStore();
    const body = subscriptionBody({ type: 'subscription.created', at: at(1) });
    await send(store, body);
    expect(await send(store, body)).toEqual({ status: 200, outcome: 'unchanged' });
    expect(store.saves).toHaveLength(1);
  });

  it('answers 400 to a bad, missing or expired signature and touches nothing', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ at: at(1), prices: ['pri_cloud_pass'] });
    expect(await send(store, body, sign(body, now, 'wrong'))).toMatchObject({ status: 400, outcome: 'bad_signature', detail: 'mismatch' });
    expect(await send(store, body, null)).toMatchObject({ status: 400, outcome: 'bad_signature', detail: 'missing' });
    expect(await send(store, body, sign(body, new Date(now.getTime() - 6 * 60_000)))).toMatchObject({ status: 400, detail: 'expired' });
    expect(store.saves).toHaveLength(0);
  });

  it('answers 400 to a validly signed but malformed payload', async () => {
    const store = new MemoryStore();
    const body = JSON.stringify({ event_id: 'e', event_type: 'subscription.created', occurred_at: at(1).toISOString(), data: { id: 1 } });
    expect(await send(store, body)).toMatchObject({ status: 400, outcome: 'bad_payload' });
    const noUser = transactionBody({ at: at(1), prices: ['pri_cloud_pass'], userId: null });
    expect(await send(store, noUser)).toMatchObject({ status: 400, outcome: 'bad_payload', detail: expect.stringContaining('user_id') });
    expect(store.saves).toHaveLength(0);
  });

  it('answers 200 to events we do not handle, without touching the store', async () => {
    const store = new MemoryStore();
    const body = JSON.stringify({ event_id: 'evt_x', event_type: 'customer.updated', occurred_at: at(1).toISOString(), data: { id: 'ctm_1' } });
    expect(await send(store, body)).toEqual({ status: 200, outcome: 'ignored', detail: 'customer.updated: unsupported_event_type' });
    expect(store.saves).toHaveLength(0);
  });

  it('answers 500 when the store cannot load or save, so Paddle retries', async () => {
    const body = transactionBody({ at: at(1), prices: ['pri_cloud_pass'] });
    const loadFails = new MemoryStore();
    loadFails.failLoad = true;
    expect(await send(loadFails, body)).toEqual({ status: 500, outcome: 'store_failed', detail: 'database down' });
    const saveFails = new MemoryStore();
    saveFails.failSave = true;
    expect(await send(saveFails, body)).toEqual({ status: 500, outcome: 'store_failed', detail: 'write failed' });
    expect(saveFails.records.size).toBe(0);
  });

  it('recovers on retry after a store failure', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ at: at(1), prices: ['pri_cloud_pass'] });
    store.failSave = true;
    expect((await send(store, body)).status).toBe(500);
    store.failSave = false;
    expect((await send(store, body)).status).toBe(200);
    expect(store.records.get('user_1')?.passes).toHaveLength(1);
  });

  it('answers 500 when the secret is not configured', async () => {
    const store = new MemoryStore();
    const body = transactionBody({ at: at(1), prices: ['pri_cloud_pass'] });
    expect(await send(store, body, sign(body, now), { secret: '', env: ENV })).toMatchObject({ status: 500, outcome: 'not_configured' });
  });
});
