# Forwarding inbox

The Cloudflare Email Worker receives mail for `u-<token>@<INBOUND_DOMAIN>` and sends the original MIME
bytes to the app. Each token contains about 78 bits of randomness and is case-insensitive. The app
preserves the outer headers for automatic forwards. It unwraps English and German inline forwards
from an owner address when Cloudflare reports a DMARC pass for that address's domain. It scans for
the forward in the unquoted part of the message and marks a match with `forwardedByOwner`.
If the original date omits its timezone, the parser uses the UTC offset from the outer `Date` header.
The displayed date is capped at the outer date. If the original date cannot be resolved, the parser
uses the outer date, or the arrival time if the outer date is missing or invalid.

## Set up Email Routing

1. For a multi-user setup, choose a dedicated inbound domain whose root is a Cloudflare zone apex.
   Enable **Compute → Email Service → Email Routing** and let Cloudflare add the MX and TXT records.
2. Deploy the Worker once the app endpoint below is available. From the repository root, run:

   ```sh
   pnpm --dir inbound exec wrangler deploy --var INBOUND_DOMAIN:inbox.example.net --var APP_URL:https://app.example.com
   pnpm --dir inbound exec wrangler secret put INBOUND_SECRET
   ```

   Set the same `INBOUND_DOMAIN` and `INBOUND_SECRET` on the app. Use a shared secret generated
   from at least 32 random bytes. `APP_URL` is the app's HTTPS origin.
3. In **Email Routing → Routing rules**, enable **Catch-all** and select **Send to a Worker**.
   Cloudflare supports catch-all rules only on a zone apex.
   For an ordinary subdomain such as `in.example.com`, enable the subdomain under **Settings**
   and create a literal routing rule for each forwarding address, up to 200 rules per domain.
   See [subdomain configuration](https://developers.cloudflare.com/email-service/configuration/subdomains/)
   and [Email Routing limits](https://developers.cloudflare.com/email-service/platform/limits/#email-routing-limits).

During secret rotation, configure `INBOUND_PREVIOUS_SECRET` alongside `INBOUND_SECRET` on both the
Worker and the app. The Worker signs with the current secret and retries once with the previous one
when the app returns 401 or 403. The app accepts either secret. Remove the previous secret after
both deployments use the new one and the five-minute signature window has elapsed.

## App integration after multi-user support

1. Add `inbound_addresses (user_id, token, created_at, revoked_at)` with a unique token. Use a
   narrowly scoped lookup to resolve an active token to a user before opening the user's RLS context.
2. Add `POST /api/inbound` on the Node runtime. Limit the route to verifying and durably enqueueing
   the original bytes after resolving the recipient and applying a per-user rate limit. Cap the body
   at 5 MiB. The body is `message/rfc822`, with the lowercased SMTP envelope recipient in
   `X-Inbound-Recipient`, Unix milliseconds in `X-Inbound-Timestamp`, and the lowercase
   hex HMAC-SHA256 of `timestamp.recipient.` followed by the body bytes in `X-Inbound-Signature`.
   `verifyInboundSignature` checks the configured recipient domain and accepts timestamps within
   five minutes of the app clock. Return 401 or 403 before enqueueing when authentication fails.
3. Use a background worker with a hard timeout that can stop parsing. Pass the resolved user's
   mailbox addresses as `ownAddresses` to `classifyInbound`. HTML conversion reads at most 65,536
   characters, and classification uses at most 4,000 characters of body text. Dedupe per user with
   an atomic unique insert using `mail.dedupeKey`, which uses the outer Message-ID when present and
   SHA-256 of the entire raw request body otherwise. When an owner forward has a resolvable original
   date, `mail.forwardDedupeKey` hashes the original sender address, decoded subject, and original
   date in UTC. Return success for accepted duplicates.
4. Route classified job mail through the Gmail path's existing matching, judge, and owner
   confirmation flow. Show Gmail codes and links only for `gmail-confirmation`. This requires
   `dmarc=pass` for `google.com` in the first `Authentication-Results` header from `mx.cloudflare.net`
   and an owned requesting mailbox. `suspicious-confirmation` carries the requesting address when
   one was found. The user completes confirmation. Outlook and GMX confirmation formats need
   separate samples and handling. See [Cloudflare's authentication results guidance](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results).

The Worker treats HTTP 401, 403, 404, 408, 429, and 5xx as temporary. Other 4xx responses reject the
mail permanently. Cloudflare returns a temporary SMTP error when the Worker throws. The sending
server controls redelivery. See the [Cloudflare email handler](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#error-handling).

Run `pnpm --dir inbound test` for the Worker tests and `pnpm --dir web test tests/inbound.test.ts`
for MIME parsing and signature verification. Both run locally without Cloudflare.
