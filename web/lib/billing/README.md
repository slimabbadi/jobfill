# Billing core

Paddle Billing (merchant of record, so Paddle collects EU VAT) is the only payment provider. These modules
are standalone and pure: nothing here touches the database, auth or the UI. They are wired up after the
multi-user work lands (see "Integration steps").

| File | Job |
| --- | --- |
| `plans.ts` | Plan catalog and Paddle price id → plan lookup |
| `webhook.ts` | `Paddle-Signature` verification |
| `events.ts` | zod parsing of the five events we use |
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

- Active or trialing subscription: its tier until the period end. A scheduled or completed cancellation keeps
  access until the paid period ends (`reason: 'subscription_ending'`).
- `past_due`: access continues for 7 days after the period end (`subscription_grace`), then stops.
  `paused`: no access.
- A pass runs 90 days from purchase. Buying another while one is active extends from the current end;
  after a gap it starts from the new purchase. Stacking is per tier (an AI pass doesn't extend a Cloud pass).
- When grants overlap, the highest tier wins; within a tier the one lasting longest. `until` is the end of
  that winning grant, not of the lower tier that follows it.
- A refunded or charged-back pass is **not** revoked yet (see "Not covered").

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
| 200 | Applied, already applied (replay), or an event type/price we ignore |
| 400 | Bad, missing or expired signature; malformed payload; no `custom_data.user_id` |
| 500 | Store failed, or `PADDLE_WEBHOOK_SECRET` isn't set. Paddle retries |

- The signature is HMAC-SHA256 over `${ts}:${rawBody}`, compared in constant time against every `h1` in
  the header (Paddle sends several during secret rotation). The timestamp tolerance is 5 minutes either
  way; Paddle's SDKs default to 5 seconds.
- `rawBody` must be the request text exactly as received. Don't `JSON.parse` and re-stringify it.
- Events are deduplicated and ordered by `(occurred_at, event_id)`. Paddle doesn't guarantee delivery order.

## Integration steps (after the multi-user task)

1. **Table.** One row per user: `user_id` (unique, FK), `paddle_customer_id`, subscription columns
   (`subscription_id`, `plan_id`, `status`, `current_period_end`, `cancel_at`, `sub_as_of`,
   `sub_as_of_event_id`), `passes` (jsonb array of `{transactionId, planId, tier, grantedAt}`; revive the
   dates on load), `last_event_id`, `last_event_at`. Add a unique index on `paddle_customer_id`. Generate the
   migration with Drizzle.
2. **`BillingStore` over Drizzle.** `load` reads the row; `save` upserts it and records `eventId`.
   Make load→save atomic per user (see "Concurrency").
3. **Route `app/api/billing/webhook/route.ts`.** `POST` only, no auth, not behind the session middleware. Read the
   body with `await request.text()` (never `request.json()`), call `handleWebhook(text, request.headers,
   store, new Date())`, log `outcome`/`detail` for any non-200, and return `new Response(null, { status })`.
   Paddle expects an answer within 5 seconds, so keep the work small.
4. **Checkout.** Load Paddle.js with `NEXT_PUBLIC_PADDLE_CLIENT_TOKEN`, then
   `Paddle.Checkout.open({ items: [{ priceId, quantity: 1 }], customer: { email }, customData: { user_id } })`
   with the signed-in user's id. `user_id` must come from the session on the server, never from a form field.
   Grant nothing on the client's "checkout completed" callback; only the webhook grants access.
5. **Customer portal.** Create a portal session server-side with the Paddle API using the stored
   `paddle_customer_id`, and link to it from Settings.
6. **Enforce server-side.** Call `entitlementFor(record, new Date())` in the server code that gates Cloud
   features (sync, Gmail worker) and AI features, never in UI-only checks. The worker needs the same check.

## Concurrency

Paddle can deliver two events for one user at once (for example `subscription.created` and
`transaction.completed`). With separate `load` and `save` calls, both can read the old record and the second
write wins, losing the first. When implementing the store, lock the user's row for the whole
load→apply→save (`SELECT … FOR UPDATE` in a transaction, or a `version` column with a retry). If that is
awkward behind two calls, change the interface to `update(userId, fn)`; `handleWebhook` needs only a small edit.

## Not covered yet

- **Refunds and chargebacks** (`adjustment.created` / `adjustment.updated`): a refunded pass keeps its access.
- **Missing `custom_data.user_id`** returns 400 rather than guessing the user. If Paddle doesn't copy checkout
  `custom_data` onto subscriptions, `subscription.*` events will be rejected; check this in the sandbox first.
  The fix is a `findUserBySubscriptionId` on the store.
- One live subscription per user is assumed. Upgrades between plans must change the existing subscription
  (Paddle's subscription update), not create a second one.
- Quantity above 1 is not honoured.
