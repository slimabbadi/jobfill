# Forwarding inbox

The Cloudflare Email Worker receives mail for `u-<token>@<INBOUND_DOMAIN>` and sends the original MIME
bytes to the app. Each token contains about 78 bits of randomness. The app parser uses the original
headers for automatic forwards and recognizes common English and German inline forward formats.
When an inline forward gives a date without a timezone, the parser treats it as UTC.

## Set up Email Routing

1. Choose a receiving domain and enable **Compute → Email Service → Email Routing** for it in
   Cloudflare. Let Cloudflare add the required MX and TXT records. Use a dedicated receiving
   domain if the existing domain already has a mail provider.
2. Deploy the Worker once the app endpoint below is available. From the repository root, run:

   ```sh
   pnpm --dir inbound exec wrangler deploy --var INBOUND_DOMAIN:inbox.example.net --var APP_URL:https://app.example.com
   pnpm --dir inbound exec wrangler secret put INBOUND_SECRET
   ```

   Set the same `INBOUND_DOMAIN` and `INBOUND_SECRET` on the app. Use a shared secret generated
   from at least 32 random bytes. `APP_URL` is the app's HTTPS origin.
3. In **Email Routing → Routing rules**, enable **Catch-all** and select **Send to a Worker**.
   Cloudflare supports catch-all rules only on a [zone apex](https://developers.cloudflare.com/email-service/configuration/subdomains/).
   For an ordinary subdomain such as `in.example.com`, enable the subdomain under **Settings**
   and create a literal routing rule for each forwarding address.

## App integration after multi-user support

1. Add `inbound_addresses (user_id, token, created_at, revoked_at)` with a unique token. Use a
   narrowly scoped lookup to resolve an active token to a user before opening the user's RLS context.
2. Add `POST /api/inbound` on the Node runtime. Cap the request body at 5 MiB. Verify the HMAC on
   the original bytes before parsing MIME. The body is `message/rfc822`, with the SMTP envelope
   recipient in `X-Inbound-Recipient`, Unix milliseconds in `X-Inbound-Timestamp`, and the lowercase
   hex HMAC-SHA256 of `timestamp.recipient.` followed by the body bytes in `X-Inbound-Signature`.
   Accept timestamps within five minutes of the app clock.
3. Look up the token, set the recipient's RLS context, and apply a per-user rate limit. Dedupe on
   the outer Message-ID per user with an atomic unique insert. A missing Message-ID never matches
   another missing ID. Return success for accepted duplicates. Use HTTP 4xx for permanent failures
   and HTTP 503 for temporary failures, including a rate limit that should allow redelivery.
   The Worker rejects 4xx permanently. For exceptions, Cloudflare returns a temporary SMTP error
   and the sending server decides when to retry. See the [Cloudflare email handler](https://developers.cloudflare.com/workers/runtime-apis/handlers/email/#error-handling).
4. Classify and store mail through the Gmail path's existing matching, judge, and owner confirmation
   flow. Treat Gmail confirmations as a separate user-visible result. Verify Google's sender
   authentication at ingress before showing the code or link, since the Worker signature
   authenticates the transport to the app. The user completes confirmation. Outlook and GMX
   confirmation formats need separate samples and handling.

Run `pnpm --dir inbound test` for the Worker tests and `pnpm --dir web test tests/inbound.test.ts`
for MIME parsing and signature verification. Both run locally without Cloudflare.
