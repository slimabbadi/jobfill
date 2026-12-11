# Commercial roadmap: phase specs

The hosted service is Jobfill Cloud; the product name is being changed (see "Rename" below). The
owner settled these decisions on 2026-12-11, and the specs build on them:

- AGPL-3.0-only for the whole repo.
- German-speaking markets (DACH) first, in German and English.
- Paddle Billing as merchant of record. Prices to test in the beta:
  - Cloud: €8 a month, or a €19 pass for 90 days that does not renew.
  - Cloud + AI: €14 a month, or a €34 pass for 90 days.
- A forwarding inbox alongside Gmail OAuth, so Google's review cannot block the launch.
- Legal work (company, Impressum, terms, privacy policy) is deferred. Nothing public or paid goes
  live until it is done.

Each task names what it depends on, what "done" means, and who does it. **Agent** tasks are
delegated and then reviewed by a fresh model before they merge. **Owner** tasks need accounts,
money or legal identity, so only the owner can do them.

## Status

| Phase | Work | State |
|---|---|---|
| 0 | Licence, name check, waitlist pages | Done. Rename decision open. |
| 1a | Users, `user_id` everywhere, RLS, upgrade path, worker per mailbox, account deletion | Built; in review |
| 1b | Paddle billing core: plans, webhook signatures, entitlement rules | Merged; not wired yet |
| 2-prep | Forwarding inbox core and Cloudflare Email Worker | Fixing review findings |
| 2-prep | Security CI, Dependabot, CASA readiness checklist | Merged |
| ops | Worker image without build tooling | Merged |
| ext | Workday autofill; Ashby and SmartRecruiters fixtures | In progress |

## Phase 1c: wire billing

Depends on Phase 1a being merged.

1. **Billing table** (agent)
   - Add a `billing_records` table under RLS: `user_id` as the primary key, the Paddle customer id
     without a unique index, and the record as jsonb.
   - Implement `BillingStore.update`: `INSERT … ON CONFLICT DO NOTHING`, then `SELECT … FOR UPDATE`,
     both in one transaction.
   - Implement `findUserId`, which looks the user up by transaction or subscription id.
   - Done when two concurrent `update` calls for a brand-new user both apply, tested on real
     Postgres.
2. **Webhook route** `POST /api/billing/webhook` (agent)
   - Reads the raw body and calls `handleWebhook`.
   - Runs outside any user session. It sets the tenant only after resolving the user.
   - Logs every outcome.
   - Done when a signed fixture returns 200 and a tampered one returns 400.
3. **Checkout** (agent)
   - The server creates a Paddle transaction with `custom_data.user_id`.
   - The browser opens Paddle.js checkout using that `transactionId`.
   - Selling a pass is blocked while a subscription of the same or a higher tier is active.
   - Add a customer-portal link in Settings.
4. **Enforce plans on the server** (agent)
   - One `entitlementFor(userId)` call gates the Cloud features: web board sync, Gmail and the
     forwarding inbox, and AI sorting.
   - Self-host mode (`OWNER_EMAIL` set) always gets the full product.
   - Done when a test shows a free user cannot connect Gmail or sync, and a paying user can.
5. **Settings > Plan** (agent): current plan, when it ends, upgrade and manage buttons. Follow
   DESIGN.md.
6. **Paddle setup** (owner)
   - Create a sandbox account with the products and prices.
   - Add a notification destination and set the env vars.
   - Then run the sandbox checks in `web/lib/billing/README.md`: whether retries are re-signed,
     and whether `custom_data` reaches renewals.
7. **Review** with a fresh model, focused on money paths.

## Phase 1d: sign in to the cloud from the extension

Depends on Phase 1a.

1. **Device flow** (agent)
   - The extension shows "Sign in to Jobfill Cloud".
   - It opens `/connect?code=…` in a tab. The signed-in user approves there.
   - The extension polls and receives a device token scoped to that user.
   - The server URL is built in, with an override for self-hosters.
   - Done when the e2e test signs in against a local server and sync starts.
2. **Keep the manual setup** for self-hosters: server URL plus device token, as today.
3. **Revoking**: removing the device in Settings stops sync within one request.

## Phase 2a: wire the forwarding inbox

Depends on Phase 1a and on the forwarding-inbox fixes being merged.

1. **Addresses table** (agent)
   - `inbound_addresses (user_id, token, created_at, revoked_at)` under RLS.
   - Settings shows the user's address. Add "Regenerate", which revokes the old one.
2. **Inbound route** `POST /api/inbound` (agent)
   - It only verifies the signature, looks up the token, and queues the raw bytes for the user.
   - It answers fast. Parsing happens in the worker with a timeout.
   - Dedupe on Message-ID, falling back to a hash of the body.
3. **Worker** (agent)
   - Parse the queued mail with `classifyInbound`, passing `ownAddresses`: the user's sign-in
     email plus any addresses they add.
   - Store the mail in the same tables the Gmail path uses, so Today and the job timeline work
     unchanged.
4. **Forwarding confirmation** (agent)
   - Show Gmail's confirmation code and link in Settings, only when the request came from one of
     the user's own addresses.
   - Flag a suspicious one instead of showing it.
5. **Setup guide** (agent): step-by-step filter setup for Gmail, Outlook, GMX and web.de, in
   German and English.
6. **Inbound domain** (owner)
   - Buy a separate domain for incoming mail. Cloudflare's catch-all routing works only on a whole
     domain, not a subdomain.
   - Turn on Email Routing, deploy `inbound/`, and set its secrets.
7. **Review.**

## Phase 2b: worker queue and limits

Depends on Phase 1a.

1. **Queue** (agent)
   - A queue in Postgres (pg-boss or a jobs table) for each mailbox's sync and each piece of
     inbound mail.
   - Retries with backoff, one job per mailbox at a time, and a global concurrency cap.
   - Done when one slow or failing mailbox cannot delay the others, tested with a fake Gmail.
2. **Gmail quota** (agent): back off for each user on 429 and `userRateLimitExceeded`. Show the
   problem on the Settings Gmail panel.
3. **Watch renewal** (agent)
   - Renew each mailbox's watch before it expires, scheduled per mailbox.
   - Alert when renewal keeps failing.

## Phase 2c: close the CASA gaps

Most of this depends on Phase 1a. See `docs/casa-readiness.md` for the full gap list.

1. **Retention** (agent)
   - Extend the 12-month deletion to filed email excerpts and malformed cache rows.
   - Document how long backups are kept.
   - Add a test that rows past the retention date are deleted.
2. **Encryption keys** (agent)
   - Encrypt tokens with a dedicated key (`TOKEN_ENCRYPTION_KEY`) instead of one derived from the
     auth secret.
   - Support rotation: key ids in the ciphertext, and re-encryption with the new key.
   - Write down which other columns hold personal data and decide on each.
3. **Sessions** (agent)
   - Set the session lifetime and idle timeout, and make revoking sessions work.
   - Add tests that attack sessions: a stolen or expired cookie, and a session that is still in
     use after the account is deleted.
4. **Sync and events limits** (agent)
   - Cap request body size and rate-limit each device and user.
   - Keep an audit log of device-token use: created, used from where, revoked.
5. **Security headers** (agent): CSP, HSTS, frame-ancestors and referrer-policy on the web app,
   tested.
6. **Google verification packet** (owner, with an agent drafting)
   - Verified domain, homepage and privacy policy URL.
   - A demo video of the consent screen and how the scope is used.
   - The scope justification drafted in `docs/casa-readiness.md`.
   - Submit, then book a CASA lab. This takes weeks, so start as soon as the domain and the
     privacy page exist.

## Phase 2d: German interface

Depends on Phase 1a, because it touches every page.

1. **Translations** (agent)
   - A typed dictionary per language for the web app and the extension. No i18n library unless
     plural rules need one.
   - The language follows the browser, with an override in Settings.
   - Done when every screen has natural German copy, the waitlist pages share the same mechanism,
     and the existing tests pass in both languages.
2. **Native read** (owner): a German speaker proofreads it.

## Rename

Depends on the owner's final pick (Trackiki or Formlaro) and on Phase 1a being merged.

1. **Rename sweep** (agent)
   - Change user-facing text everywhere: extension name and manifest, web app, waitlist pages,
     README, PRIVACY, DEPLOY, the docs, and the sign-in screen.
   - Keep internal identifiers (`jobfill_*` tables and roles, `JOBFILL_*` env vars, the package
     names) so existing installs keep working.
   - Done when a search for "Jobfill" finds only internal identifiers and a changelog note.
2. **Trademark and domains** (owner)
   - A trademark attorney clears the name. For Trackiki, ask specifically about the TRACKI marks.
   - Register the domains.
   - File the trademark: an EU mark plus a Swiss mark, in classes 9, 35 and 42.

## Phase 2e: legal pages and store listings (deferred)

Depends on the company existing and on the name.

1. **Company** (owner): found a UG (haftungsbeschränkt), with a tax adviser's input on VAT through
   Paddle.
2. **Legal drafts** (agent drafts, owner and a lawyer approve)
   - A privacy policy for the hosted service: controller, subprocessors, legal bases, retention,
     and the rights to export and delete data.
   - Terms of service and a refund policy that covers the EU 14-day withdrawal right for digital
     services.
   - An Impressum under §5 DDG.
   - A data processing agreement with each subprocessor.
3. **Double opt-in** (agent)
   - Pick a mail provider (EU-hosted, e.g. a transactional mail service) and send the waitlist
     confirmation.
   - Only confirmed addresses get mail.
4. **Store listings** (agent drafts, owner submits)
   - Chrome Web Store, Edge Add-ons and Firefox AMO: descriptions in German and English,
     screenshots, and data-use disclosures that match the privacy policy.
   - Justify the host permissions the extension asks for.

## Phase 3: private beta (target weeks 10–14)

Depends on 1a, 1c, 1d and 2a. Gmail OAuth stays within Google's 100-test-user cap until
verification passes.

1. **Hosting** (owner chooses, agent sets up)
   - App and managed Postgres in the EU, with point-in-time recovery.
   - A staging environment, Sentry with email bodies stripped, uptime alerts, and a written
     incident runbook.
2. **Invitations** (agent): a small admin command or page to invite waitlist entries, which sets
   `invited_at`, sends the invite email and shows the count.
3. **Feedback** (agent): an in-app "Send feedback" link and opt-in reports of fields that didn't
   fill (domain and field label only, never values).
4. **Measurement** (agent): the six metrics in the plan (activation, connect rate, conversion,
   value, fill rate, good churn), counted server-side with no third-party tracking.
5. **Run the beta** (owner)
   - 20–100 users and weekly feedback calls.
   - Test the €8 and €19 prices with a "would you pay" step before billing goes live.

## Phase 4: public launch (target weeks 15–16)

Depends on Phase 3 learnings, the company, the legal pages, and live billing.

1. **Marketing site** (agent): landing, pricing, a "self-host" page and the privacy promise, in
   German and English, built on the waitlist pages.
2. **Live payments** (owner flips, agent verifies): move Paddle from sandbox to live, and run an
   end-to-end purchase, renewal and refund on a real card.
3. **Launch** (owner): Show HN, Product Hunt, German communities, and the extension store
   listings.

## Phase 5: growth (months 5–12)

1. **Outlook** through Microsoft Graph, with its own verification path.
2. **More job-application systems**: Workday, then iCIMS, Taleo and SuccessFactors variants.
   Fixture tests per ATS, fed by the opt-in reports of fields that didn't fill.
3. **AI features in Cloud + AI**: draft answers to screening questions from the profile. They are
   only ever filled into the form and never submitted.
4. **A coach plan**: career coaches see the boards their clients choose to share.
5. **Search guides**: one page per ATS, in German and English.

## Rules for every agent task

- Follow AGENTS.md:
  - SQL counts and narrow selects.
  - `EXPLAIN (ANALYZE, BUFFERS)` for growing tables.
  - Handle background failures where the work is launched.
  - The extension size check.
- Write a failing test first for each bug or finding.
- Run typecheck and tests in every package the task touches, and report exit codes.
- Work on a branch in a worktree. No push and no PR unless the owner asks.
- Get a review from a model other than the author's before merging anything that touches auth,
  tenant data, money or mail parsing.
