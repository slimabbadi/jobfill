# Billing core

Paddle Billing (merchant of record, so Paddle collects EU VAT) is the only payment provider. These modules
are standalone and pure: nothing here touches the database, auth or the UI. They are wired up after the
multi-user work lands (see "Integration steps").

| File | Job |
| --- | --- |
| `plans.ts` | Plan catalog and Paddle price id → plan lookup |
| `webhook.ts` | `Paddle-Signature` verification |
| `timestamps.ts` | Microsecond-safe timestamp normalising and ordering |
| `events.ts` | zod parsing of the events we use: `transaction.completed`, every `subscription.*`, `adjustment.created`/`updated` |
| `entitlements.ts` | `applyEvent` (idempotent, order-safe) and `entitlementFor` |
| `store.ts` | `BillingStore` interface and `handleWebhook` |

## Plans

| Plan id | Tier | Kind | Price | Grants |
| --- | --- | --- | --- | --- |
| `cloud-monthly` | cloud | subscription | EUR 8 / month | until the period end Paddle reports |
| `cloud-pass` | cloud | one-time | EUR 19 | 90 days, no renewal |
| `ai-monthly` | ai | subscription | EUR 14 / month | until the period end |
| `ai-pass` | ai | one-time | EUR 34 | 90 days of Cloud + AI, no renewal |

Free needs no record. Prices live in Paddle; the catalog only says what each price grants.

Rules in `entitlementFor`:

- Active or trialing subscription: its tier until the period end **plus 1 day** (`RENEWAL_LEEWAY_DAYS`), so a
  renewal webhook that is a few hours late doesn't lock out a paying user. A scheduled cancellation gets no
  leeway: no renewal is coming. A scheduled or completed cancellation keeps access until the paid period ends
  (`reason: 'subscription_ending'`).
- `paidThrough` is tracked per subscription: the newest `billing_period.ends_at` of its
  `transaction.completed` events, plus the initial period from `subscription.created`/`activated`/`trialing`.
  It only grows, so arrival order doesn't matter. A `canceled` subscription keeps access until `paidThrough`,
  never the period Paddle reported last (after a failed renewal that period was never paid).
- `past_due`: Paddle's payload already carries the new, **unpaid** billing period, so the grace is measured
  from that period's `starts_at` (or the event time if it has none): 7 days (`subscription_grace`), then
  access stops, however long Paddle's dunning keeps retrying. Dunning ends in `canceled` with no billing period,
  which grants nothing beyond `paidThrough`.
- `paused`: no access from the pause time.
- A subscription whose status we don't recognise is stored as `unknown` and grants nothing; the webhook still
  answers 200 with outcome `unknown_status`, which should be logged and alerted on.
- A user can have several subscriptions. State is kept per subscription id, events are ordered per
  subscription, and the highest tier across all live subscriptions and passes wins.
- A pass runs 90 days from purchase. Buying another while one is active extends from the current end;
  after a gap it starts from the new purchase. Stacking is per tier (an AI pass doesn't extend a Cloud pass).
- When grants overlap, the highest tier wins; within a tier the one lasting longest. `until` is the end of
  that winning grant, not of the lower tier that follows it.
- **Refunds and chargebacks** (`adjustment.created` / `adjustment.updated`): an approved **full** refund or
  chargeback revokes the pass bought in that transaction (`revokedAt`; revoked passes are skipped when
  stacking), and for a subscription payment ends that subscription's access at the adjustment time
  (`refundedAt`). `chargeback_reverse` restores both, and so does a later payment. **Partial refunds and
  partial chargebacks keep access** (owner policy). Credits and chargeback warnings are ignored.
  Adjustments are kept as a log, so they are idempotent and order-safe, including one that arrives before
  its `transaction.completed`.

## Environment variables

| Variable | Value |
| --- | --- |
| `PADDLE_WEBHOOK_SECRET` | Secret of the notification destination (`pdl_ntfset_…`) |
| `PADDLE_PRICE_CLOUD_MONTHLY` | Price id (`pri_…`) of the EUR 8 monthly price |
| `PADDLE_PRICE_CLOUD_PASS` | EUR 19 one-time price |
| `PADDLE_PRICE_AI_MONTHLY` | EUR 14 monthly price |
| `PADDLE_PRICE_AI_PASS` | EUR 34 one-time price |
| `NEXT_PUBLIC_PADDLE_CLIENT_TOKEN` | Client-side token for Paddle.js (integration step, not read by this code) |

Sandbox and live have different ids, secrets and tokens. Keep them in separate environments.

## Paddle dashboard setup

Do this in the sandbox first.

1. **Products.** Create "Jobfill Cloud" and "Jobfill Cloud + AI".
2. **Prices.**
   - Cloud: EUR 8 recurring monthly, and EUR 19 one-time.
   - Cloud + AI: EUR 14 recurring monthly, and EUR 34 one-time.
   - Set tax mode to *exclusive* or *inclusive* deliberately (EU consumers expect VAT-inclusive prices).
   - Copy each `pri_…` id into the matching env var.
3. **Notification destination** (Developer tools → Notifications): URL `https://<host>/api/billing/webhook`,
   type webhook. Copy its secret into `PADDLE_WEBHOOK_SECRET`. Subscribe to:
   `transaction.completed`, `subscription.created`, `subscription.updated`, `subscription.canceled`,
   `subscription.past_due`. Other events are acknowledged and ignored, so subscribing to more is harmless.
4. **Checkout** (Checkout settings): set the default payment link / approved domain to the web app's host.
5. **Customer portal**: enable it, so customers can cancel, update their card and download invoices.

## Webhook behaviour

`handleWebhook(rawBody, headers, store, now)` returns `{ status, outcome, detail? }`:

| Status | When |
| --- | --- |
| 200 | Applied, already applied (replay), an unknown subscription status (`unknown_status`), or an event type/price/partial adjustment we ignore |
| 400 | Bad, missing or expired signature; malformed payload; no `custom_data.user_id` |
| 500 | Store failed, `PADDLE_WEBHOOK_SECRET` isn't set, or a refund/chargeback names a transaction we don't have yet (`unresolved`). Paddle retries |

- The signature is HMAC-SHA256 over `${ts}:${rawBody}`, compared in constant time against every `h1` in
  the header (Paddle sends several during secret rotation). The timestamp tolerance is 5 minutes either
  way; Paddle's SDKs default to 5 seconds.
- `rawBody` must be the request text exactly as received. Don't `JSON.parse` and re-stringify it.
- Events are deduplicated and ordered by `(occurred_at, event_id)`, per subscription and per adjustment.
  Paddle doesn't guarantee delivery order. `occurred_at` has microseconds, so ordering compares the raw
  timestamp strings (normalised to fixed width in `timestamps.ts`), never `Date`, which truncates to
  milliseconds.
- There is no event-id table. `applyEvent` is idempotent by itself: a redelivery returns the same record and
  the store skips the write.
- **Paddle retries every non-200 answer**, 400 included: on live accounts up to 60 attempts over about two
  days, in the sandbox 3 attempts in about two minutes. 400 means "retrying won't help", not "don't resend".
  Log `outcome` and `detail` for every non-200 and for `unknown_status`.
- A refund or chargeback has no `custom_data`, so the user is found with `store.findUserId` from the
  transaction or subscription id. When nothing matches yet (the adjustment beat its transaction) the answer is
  500 `unresolved` and Paddle retries; by then the transaction has normally landed. This is thin in the
  sandbox, where retries stop after about two minutes.
- **To verify in the sandbox:** that a retried delivery is re-signed with a fresh `ts`. Paddle's docs don't say.
  If retries reuse the original `Paddle-Signature`, a retry later than the 5-minute tolerance fails with
  `expired`, and the tolerance has to widen or the check has to drop the timestamp for known-event replays.

## Integration steps (after the multi-user task)

1. **Table.** One row per user: `user_id` (unique, FK), `paddle_customer_id`, `subscriptions` (jsonb object
   keyed by subscription id, each a `SubscriptionState`), `passes` (jsonb array of `PassGrant`),
   `adjustments` (jsonb object keyed by adjustment id), `last_event_id`, `last_event_at`. Dates inside the jsonb
   are ISO strings on disk; revive them on load. Index `paddle_customer_id` **non-uniquely**: two Jobfill
   accounts with the same email can share one Paddle customer, so a unique index would make the second
   account's webhooks fail. For `findUserId`, look up by transaction id and subscription id (a GIN index on the
   jsonb, or a small side table keyed by id, once the table grows). Generate the migration with Drizzle.
2. **`BillingStore` over Drizzle.** `update(userId, fn)` runs in one transaction: insert an empty row
   `ON CONFLICT DO NOTHING`, `SELECT … FOR UPDATE` it, call `fn`, and write back only when `fn` returned a
   different object (see "Concurrency"). `findUserId` answers adjustment lookups.
3. **Route `app/api/billing/webhook/route.ts`.** `POST` only, no auth, not behind the session middleware. Read the
   body with `await request.text()` (never `request.json()`), call `handleWebhook(text, request.headers,
   store, new Date())`, log `outcome`/`detail` for any non-200, and return `new Response(null, { status })`.
   Paddle expects an answer within 5 seconds, so keep the work small.
4. **Checkout.** Create the checkout **server-side** as a Paddle transaction (`POST /transactions`) with
   `items: [{ price_id, quantity: 1 }]` and `custom_data: { user_id }`, where `user_id` comes from the signed-in
   session. The browser then only opens Paddle.js with that transaction:
   `Paddle.Checkout.open({ transactionId })`, using `NEXT_PUBLIC_PADDLE_CLIENT_TOKEN`. Never pass
   `customData` from the browser: client-set custom data can be edited, so a user could attach a purchase to
   someone else's account. Grant nothing on the client's "checkout completed" callback; only the webhook grants
   access.
   **Owner policy, enforced when the transaction is created:** refuse to sell a pass while the user has an
   active subscription of the same or a higher tier (a Cloud pass during any subscription, an AI pass during an
   AI subscription). The webhook still accepts such a purchase if it happens, since the money was taken.
5. **Customer portal.** Create a portal session server-side with the Paddle API using the stored
   `paddle_customer_id`, and link to it from Settings.
6. **Enforce server-side.** Call `entitlementFor(record, new Date())` in the server code that gates Cloud
   features (sync, Gmail worker) and AI features, never in UI-only checks. The worker needs the same check.

## Concurrency

Paddle can deliver two events for one user at once (for example `subscription.created` and
`transaction.completed`). With a separate read and write, both can read the old record and the second write
wins, losing the first. So the store interface is `update(userId, fn)`, and the database layer must run it as:

```sql
BEGIN;
INSERT INTO billing (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING;
SELECT * FROM billing WHERE user_id = $1 FOR UPDATE;
-- run fn(record) in application code, then, only if it returned a different record:
UPDATE billing SET … WHERE user_id = $1;
COMMIT;
```

The insert comes first so a first-time payer has a row to lock; without it two concurrent first events both see
"no row" and one overwrites the other. `fn` must stay synchronous and free of I/O. Test it on a real Postgres
with two concurrent `update` calls for a new user.

## Custom data and the user id

`custom_data.user_id` is set on the checkout transaction (see step 4). Paddle copies a transaction's custom data
to the subscription it creates, and a subscription's custom data to the renewal transactions made from it
([custom data](https://developer.paddle.com/build/transactions/custom-data)), so `subscription.*` and renewal
`transaction.completed` events carry it too. Adjustments do not (see "Webhook behaviour").

A subscription created from the Paddle dashboard or API has no `user_id`. Those events currently return 400
`bad_payload`. Add a fallback before relying on them: when `custom_data.user_id` is missing, look the user up
with a `findUserBySubscriptionId` on the store (the subscription is already in a record from its first event).

## Not covered yet

- Subscriptions created outside our checkout have no `user_id` (see above).
- Upgrades between plans should change the existing subscription (Paddle's subscription update) rather than
  create a second one, though several subscriptions are now tolerated and the highest tier wins.
- A refund adjustment that has no `subscription_id` for a subscription payment cannot end the subscription;
  Paddle sets it on adjustments for subscription transactions.
- Quantity above 1 is not honoured.
