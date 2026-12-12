# CASA and Gmail OAuth readiness

Assessment baseline: `d174dde856c4e915dadc93c50438b41dd060eb1a` (2026-12-11), plus the security CI
added in this change. This is a source-review and local-test baseline, **not a CASA audit, an
ASVS certification, or evidence that the deployed service passes Google's review**.

Google requires an annual security assessment for apps using restricted scopes such as
`gmail.readonly`. CASA is based on OWASP ASVS, and an authorized lab validates the application,
deployment infrastructure, and user-data storage. **Assumption:** “Tier 2” means the lab-tested
assessment requested for this project, and the hosted deployment retains the current single-owner
model unless another task changes it. The final scope and assurance level are set by Google and the
lab. Re-check this document after remediation and before the lab engagement.

Sources: [Google verification requirements](https://support.google.com/cloud/answer/13464321),
[Google security assessment](https://support.google.com/cloud/answer/13465431),
[CASA requirements](https://appdefensealliance.dev/casa/casa-requirements), and
[OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/).

## Highest-priority gaps

1. **Retention and deletion are not complete.** The sync deletes old `gmailMessages` rows, but email
   excerpts in `emails` and their job associations are not covered by the 365-day cleanup. Database
   backups have a separate retention schedule. Define and test deletion across live data, caches,
   jobs, backups, and third-party processors.
2. **Most sensitive data is plaintext at rest.** Among database records, only the Gmail refresh token
   is encrypted; the session cookie is JWE and off-host backups use age. Mail, jobs, notes, and
   device-token metadata rely on host/database access controls, not application-layer encryption. The
   token key is derived from the same secret as the auth session.
3. **Authentication hardening needs lab evidence.** Owner-only Google sign-in and encrypted sessions
   exist, but there is no app-enforced MFA, session revocation, or explicit idle/absolute lifetime
   policy. CSRF and cookie behavior are largely delegated to Better Auth and Next.js.
4. **The worker image no longer ships development tooling.** Trivy found three fixable critical
   Go standard-library CVEs in esbuild binaries that `tsx` and `drizzle-kit` brought into the worker
   image. The worker and the migration script are now bundled at build time and run with plain
   `node`, and the runtime image holds only `@google-cloud/pubsub` and its dependencies. The same
   Trivy gate now exits 0 on the worker image.
5. **Abuse controls are incomplete.** The public waitlist has an in-memory rate limit; the sync API
   has authenticated requests but no application rate limit, request-body cap, or replay audit.

## CASA / ASVS readiness checklist

### 1. Authentication and session management

**Today**

- Better Auth handles Google sign-in. Sessions use an encrypted JWE cookie cache, secure cookies in
  production, and OAuth state stored in a cookie: [auth.ts](../web/lib/auth.ts),
  [gmail/connect/route.ts](../web/app/api/gmail/connect/route.ts).
- Access is limited to a verified `OWNER_EMAIL`; pages and server actions call `requireOwner()`:
  [auth.ts](../web/lib/auth.ts), [app layout](../web/app/%28app%29/layout.tsx),
  [actions.ts](../web/lib/actions.ts).
- Gmail connect generates a 192-bit state value, stores it in an HTTP-only, SameSite=Lax,
  10-minute cookie, and compares it to the callback value with `timingSafeEqual`:
  [connect route](../web/app/api/gmail/connect/route.ts),
  [callback route](../web/app/api/gmail/callback/route.ts).

**Gap**

No app-level MFA policy, session revocation list, or documented idle/absolute session lifetime.
There are no authentication/session security tests beyond owner/non-owner unit cases. Development
sign-in bypass exists but is gated by `NODE_ENV=development`; deployment evidence must prove it is off.

**Fix**

Record the Better Auth version's actual CSRF, cookie, session, and OAuth implementation as the control
baseline. Add browser tests for CSRF rejection, logout invalidation, expired sessions, wrong-account
access, production cookie flags, and absence of the development bypass. Require MFA on the owner's
Google account and document recovery. Add app-enforced revocation if the single-owner model changes.

### 2. Access control

**Today**

- The server has one owner role, checked by exact verified email match, rather than a multi-tenant
  object-ownership model: [auth.ts](../web/lib/auth.ts).
- Owner checks cover app pages, Gmail connect/callback, server actions, live events, and sync.
  Device tokens authenticate the extension sync API instead: [sync route](../web/app/api/sync/route.ts),
  [device-tokens.ts](../web/lib/device-tokens.ts).
- Device tokens are 256 random bits; only SHA-256 hashes are stored. Sync accepts an owner session
  or a hashed bearer token and rejects malformed/revoked tokens: [device-tokens.ts](../web/lib/device-tokens.ts).
- Public waitlist code takes no session and reads no owner data:
  [waitlist action](../web/app/%28site%29/[locale]/actions.ts).

**Gap**

Authorization is concentrated in shared helpers and manual per-action calls. There is no automated
matrix proving every page, action, route, and SSE endpoint rejects strangers, nor tests for
cross-user access in a future multi-user deployment. Device tokens have no application-level expiry
or per-token scope; revocation is immediate database deletion.

**Fix**

Add an endpoint/action authorization test matrix and negative tests with forged session/device
credentials. Centralize route authorization where feasible. Set token expiry, rotation, and audit
requirements if tokens remain long-lived. Re-design authorization before adding more users or roles.

### 3. Input validation and injection

**Today**

- Web actions, sync mutations, Gmail payloads, and waitlist input use Zod schemas:
  [actions.ts](../web/lib/actions.ts), [sync route](../web/app/api/sync/route.ts),
  [gmail.ts](../web/lib/gmail.ts), [waitlist.ts](../web/lib/waitlist.ts).
- Job URLs are restricted to HTTP(S); queries use Drizzle parameters and advisory-lock transactions:
  [jobs.ts](../web/lib/jobs.ts), [sync-jobs.ts](../web/lib/sync-jobs.ts).
- Email HTML is converted to text with script/style/head stripping, and Gmail attachments are not
  downloaded by `readGmail`: [gmail.ts](../web/lib/gmail.ts).
- Extension sync responses and mutations are validated at the protocol boundary:
  [sync-client.ts](../src/lib/sync-client.ts), [sync-protocol.ts](../src/lib/sync-protocol.ts).

**Gap**

Schema lengths are inconsistent: some imported strings, Gmail parts, and sync history arrays lack
bounds. Request bodies are parsed without an application-level size limit. Extension backup restore
validates `applications`, and since backup format 2 the résumé variants and their links, with bounded
schemas and file sizes measured from the bytes rather than declared; profile, answers, resume, cover
letter, and settings are not fully validated: [backup.ts](../src/lib/backup.ts), with the variant
schemas in [sync-client.ts](../src/lib/sync-client.ts). CSV escaping prevents delimiter breakouts but
does not neutralize spreadsheet formulas: [backup.ts](../src/lib/backup.ts).

**Fix**

Validate every restored field and nested structure with bounded schemas; reject a damaged backup
before writing. Add request-size and nested-count limits at the API boundary. Test malformed JSON,
oversized/deep input, invalid dates, URL schemes, HTML/MIME edge cases, and CSV formula prefixes.

### 4. Cryptography at rest and in transit

**Today**

- Gmail refresh tokens use AES-256-GCM with a random 96-bit IV and authentication tag. The key is
  HKDF-SHA256 derived from `BETTER_AUTH_SECRET`: [gmail-account.ts](../web/lib/gmail-account.ts).
- The auth secret is supplied at runtime and deployment instructions require a generated value:
  [.env.example](../web/.env.example), [DEPLOY.md](../web/DEPLOY.md).
- Production deployment documents HTTPS through Cloudflare Tunnel, Caddy, or Tailscale. The extension
  sync client requires HTTPS except for loopback development: [sync-client.ts](../src/lib/sync-client.ts).

**Gap**

Only the refresh token is encrypted. Mail excerpts, jobs, notes, and local extension backups are
plaintext. The token ciphertext has no key version or associated authenticated context. The same auth
secret protects sessions and derives the token key, with no documented rotation/re-encryption process.
TLS versions, cipher policy, certificate management, and database transport encryption are deployment
settings not verified in this repository. The token key and auth secret are colocated in the web and
worker environment.

**Fix**

Document threat-model-based encryption at rest (managed disk/database encryption or field encryption),
key custody, rotation, and recovery. Version ciphertexts and add context binding. Enforce TLS policy and
certificate renewal at the edge. Verify database TLS or private-network protections. Keep production
secrets in a managed secret store and separate token-encryption keys from session-signing keys.

### 5. Error handling and logging

**Today**

- The app renders a generic recovery page: [error.tsx](../web/app/%28app%29/error.tsx). Gmail failures become
  user-facing problems and retry/backoff state: [gmail-sync.ts](../web/lib/gmail-sync.ts).
- Outbound model calls have a 30-second timeout and validated response shapes:
  [judge.ts](../web/lib/judge.ts). Worker reconnects Pub/Sub and database listeners:
  [worker/index.ts](../web/worker/index.ts).
- API responses generally avoid stack traces; sync responses use `Cache-Control: no-store`.

**Gap**

Logging is unstructured stdout/stderr with error messages and occasional upstream response bodies. There
is no correlation ID, security-event trail, redaction policy, log retention/access policy, or alerting
for repeated auth failures and anomalies. Some thrown validation errors can reach framework error
handling. Logs and error telemetry have not been reviewed for mail content or token leakage.

**Fix**

Adopt structured, redacted security logs with request IDs and defined retention/access. Never log mail
bodies, tokens, authorization headers, or raw upstream error bodies. Add tests that exercise every error
path and assert no sensitive data is returned/logged. Add alerting for auth abuse, Gmail failures,
backup failures, and scan failures. Confirm the production error-reporting configuration.

### 6. Data protection and privacy

**Today**

- Gmail requests only `gmail.readonly`; token exchange rejects a grant without that scope:
  [gmail-account.ts](../web/lib/gmail-account.ts).
- Gmail queries exclude sent mail, chats, promotions, and social categories. For unmatched mail the
  content fields stay empty, but the cache row still keeps the message ID and queued/fetched/judged/
  received timestamps. Downloaded text is truncated to 4,000 characters, stored excerpts to 600:
  [gmail-sync.ts](../web/lib/gmail-sync.ts), [emails.ts](../web/lib/emails.ts).
- The sync deletes `gmailMessages` older than 365 days and limits downloads to 20 per run:
  [gmail-sync.ts](../web/lib/gmail-sync.ts). Disconnect deletes the account/cache, attempts Google
  revocation, and leaves job-linked email excerpts: [gmail-account.ts](../web/lib/gmail-account.ts).
- Optional model classification is off by default (word matching). Mail naming a tracked company can
  be sent to the configured provider; discovery can also send job-related mail for a company not yet
  on the board: [judge.ts](../web/lib/judge.ts), [emails.ts](../web/lib/emails.ts),
  [PRIVACY.md](../PRIVACY.md).
- Production dumps are encrypted with age before off-host upload; local plaintext dumps are kept for
  14 days by default: [backup.sh](../deploy/backup.sh), [DEPLOY.md](../web/DEPLOY.md).

**Gap**

The 365-day deletion applies to `gmailMessages`, not `emails`. Filed excerpts and job links therefore
outlive the stated general retention policy until disconnect/job deletion behavior is clarified.
Malformed messages can also be marked fetched without `receivedAt`, so the age-based cleanup does not
remove those cache rows. [PRIVACY.md](../PRIVACY.md) says unmatched mail keeps only the message ID, but
the cache also retains sync timestamps. The policy also describes model input as mail naming a tracked
company, while discovery can send job-related mail for an unknown company. The policy needs to match
the implementation or vice versa. There is no user-facing complete deletion/export workflow covering
backups and processor copies.
Subprocessor contracts, retention, training restrictions, region, and deletion SLAs are not recorded.
The public policy does not identify a hosted operator or contact channel.

**Fix**

Write a data inventory and retention/deletion matrix for every table, local browser key, log, dump, and
processor. Make scheduled deletion cover all email-derived rows and reconcile it with
[PRIVACY.md](../PRIVACY.md). Add complete account deletion and export, including backup expiration and
processor deletion evidence. Reconcile policy text with implementation and publish the hosted contact.

### 7. Communications

**Today**

- Google OAuth, token, Gmail, and revocation endpoints use fixed HTTPS URLs:
  [gmail-account.ts](../web/lib/gmail-account.ts).
- The extension rejects redirects and sends its device token only to the configured HTTPS server
  origin: [sync-client.ts](../src/lib/sync-client.ts).
- Pub/Sub is used for change notifications; the worker does not trust notification payloads as mail or
  commands: [worker/index.ts](../web/worker/index.ts).

**Gap**

No repository-managed TLS policy, HSTS, CSP, or other browser security headers were found. Optional
model endpoints are operator-configurable via `AI_BASE_URL`, so data egress is not technically limited
to an approved provider list. There is no egress allowlist or certificate-pinning policy.

**Fix**

Verify and document TLS at every hop, including database and Pub/Sub. Add HSTS and a tested CSP at the
trusted HTTPS edge; add the remaining defense-in-depth headers. Restrict and approve model-provider
base URLs, validate their HTTPS origin, and disclose the exact processors. Test SSE through the
production proxy.

### 8. Malicious code and software integrity

**Today**

- Production dependency installation uses `--frozen-lockfile --ignore-scripts`:
  [Dockerfile](../Dockerfile). The image excludes `.git`, environment files, keys, backups, and build
  outputs through [.dockerignore](../.dockerignore).
- Runtime containers run as the unprivileged `node` user; the Pub/Sub key is mounted read-only:
  [Dockerfile](../Dockerfile), [docker-compose.prod.yml](../docker-compose.prod.yml).
- The extension has no remotely hosted code path in the reviewed source. It stores local data through
  the extension API and renders decoded mail as text in the web app.

**Gap**

There is no SBOM, provenance/signing verification, dependency-install policy audit, or malware scan.
The existing release workflow uses tag-pinned third-party actions rather than full commit SHAs
([release.yml](../.github/workflows/release.yml)); the new security workflow is SHA-pinned, but release
integrity remains a separate gap. The extension's `<all_urls>` permission increases the impact of a
compromised extension build: [wxt.config.ts](../wxt.config.ts).

**Fix**

SHA-pin all release actions and pin tool versions. Produce an SBOM for each image, sign images and
verify signatures at deployment. Reduce host permissions with narrower match patterns/optional host
permissions where feasible. Review lifecycle scripts and alert on new maintainers/packages. Add a
malicious-code review to release acceptance.

### 9. Business logic

**Today**

- Incoming mail creates suggestions only; status changes require owner confirmation, and discovery
  adds nothing until confirmed: [emails.ts](../web/lib/emails.ts),
  [PRODUCT.md](../PRODUCT.md).
- Job/email writes use transactions and a PostgreSQL advisory lock; duplicate imports are idempotent:
  [jobs.ts](../web/lib/jobs.ts), [emails.ts](../web/lib/emails.ts),
  [sync-jobs.ts](../web/lib/sync-jobs.ts).
- Sync uses epochs, cursors, revisions, tombstones, and timestamp-based conflict handling:
  [sync-jobs.ts](../web/lib/sync-jobs.ts) and [shared protocol](../src/lib/sync-protocol.ts).

**Gap**

Business-rule coverage is strong for happy paths and data integrity but not an abuse model. There are
no documented invariants for clock skew, replayed mutations, bulk-action races, or malicious device
clients. The server trusts client-supplied timestamps for conflict resolution. Undo is temporary UI
state, not a durable audit trail.

**Fix**

Document invariants and add adversarial tests for stale/out-of-order/replayed updates, timestamp skew,
concurrent bulk actions, and duplicate Gmail notifications. Add an append-only audit trail for security-
and privacy-relevant changes. Review whether server-issued revisions/timestamps are required.

### 10. Files

**Today**

- The hosted app does not accept arbitrary server-side file paths in the reviewed routes. Gmail
  attachment bodies are not extracted by [gmail.ts](../web/lib/gmail.ts).
- Extension backups are local JSON; the web import accepts a job list and validates it with
  `backupJobs`: [import-backup.tsx](../web/components/import-backup.tsx),
  [jobs.ts](../web/lib/jobs.ts).
- Images are built from a fixed local context and runtime secrets are mounted/provided at runtime:
  [Dockerfile](../Dockerfile), [docker-compose.prod.yml](../docker-compose.prod.yml).

**Gap**

No explicit upload byte/type/count limits, backup size limit, or filename policy is enforced in the web
import path. Restored extension data is incompletely validated (see input validation). Plaintext
backups in Downloads and browser storage are outside any server-side retention control.

**Fix**

Cap backup bytes and array counts before parsing, validate the complete backup schema, and test
truncated/zip-bomb-like deeply nested JSON. Document backup encryption options and safe deletion. Keep
server file APIs absent unless a concrete feature requires them.

### 11. API and abuse resistance

**Today**

- Sync rejects missing/invalid credentials, requires JSON for mutations, validates cursors and bodies,
  and returns 400/401/404/415 as appropriate: [sync route](../web/app/api/sync/route.ts).
- Public waitlist signup validates normalized email/consent, has a honeypot, and limits attempts per IP
  in memory: [waitlist action](../web/app/%28site%29/[locale]/actions.ts),
  [rate-limit.ts](../web/lib/rate-limit.ts).
- Outbound Gmail/model calls have timeouts or bounded retry behavior; live-event listeners clean up on
  abort: [judge.ts](../web/lib/judge.ts), [events route](../web/app/api/events/route.ts).

**Gap**

Only the waitlist is rate-limited. Sync has no body limit, per-token throttling, pagination abuse
protection, or audit events. The limiter is process-local and trusts one configurable proxy header;
its security depends on the edge overwriting that header. There is no API inventory or contract-level
security test suite.

**Fix**

Add per-token/IP rate limits, request-size limits, bounded history/page sizes, and audit logs. Use a
shared limiter if more than one web instance is deployed. Verify the trusted-proxy header configuration
and fail closed when it is absent in production. Publish an internal API inventory and abuse tests.

### 12. Configuration and deployment

**Today**

- Required runtime values are documented in [.env.example](../web/.env.example); worker startup checks
  required variables: [worker/index.ts](../web/worker/index.ts). Production Compose supplies secrets at
  runtime, publishes no database/worker port, and uses health checks:
  [docker-compose.prod.yml](../docker-compose.prod.yml).
- The web app disables the `X-Powered-By` header: [next.config.ts](../web/next.config.ts). New CI jobs use
  least-privilege permissions and SHA-pinned actions: [security.yml](../.github/workflows/security.yml).

**Gap**

There is no startup validation for `OWNER_EMAIL`, HTTPS auth URL, key length, or missing OAuth settings.
Production uses mutable base-image tags, and deployment is not tied to a signed/verified digest. No
host hardening, firewall, patch cadence, backup-access review, or incident-response runbook is present.
Security findings are not yet required merge checks.

**Fix**

Validate the full production configuration at startup. Pin base images by digest and deploy verified
image digests. Document host hardening, patch/secret rotation, firewall, backup access, and incident
response. Require the security checks after observing stable results; configure Dependabot and Code
Scanning alerts. Keep an inventory of actual cloud/edge/database settings for the lab.

### 13. Dependency hygiene

**Today**

- A committed pnpm lockfile drives frozen installs. Dependabot now covers root/web npm, GitHub Actions,
  and Docker weekly with grouped minor/patch updates: [dependabot.yml](../.github/dependabot.yml).
- Security CI adds CodeQL, OSV-Scanner, full-history Gitleaks, and Trivy scans of both built images:
  [security.yml](../.github/workflows/security.yml).
- Local baseline: `pnpm audit --prod` in both root and `web/` found **one moderate** `esbuild`
  advisory (`GHSA-67mh-4wv8-2f99`, reported as fixed in `>=0.24.3`) through `drizzle-kit` /
  `@esbuild-kit/*`. OSV-Scanner 2.7.1 against `pnpm-lock.yaml` scanned 484 packages and found four
  moderate advisories: that `esbuild` advisory plus three `css-what` 8.0.0 advisories
  (`GHSA-2xp8-p559-r942`, `GHSA-4x64-245j-54h4`, `GHSA-9j36-46c5-8qff`), all listed with fixes in
  `css-what` 8.1.0. Neither scanner reported a high/critical finding.
- Both Docker targets built successfully. Trivy 0.69.3 with `CRITICAL`, `ignore-unfixed`, and vulnerability
  scanning found no critical findings in the web image (exit 0), but found three fixable critical Go
  standard-library CVEs in esbuild binaries in the worker image (exit 1): `CVE-2024-24790` and
  `CVE-2025-68121` in esbuild 0.18.20, and `CVE-2025-68121` in esbuild 0.25.12.

**Gap**

OSV-Scanner is intentionally report-only because its reusable action has no clean production-only,
high/critical failure filter. Trivy checks only critical, fixable image vulnerabilities and does not
scan the database/Cloudflare images. The `esbuild` and `css-what` paths are development tooling
reachable from production manifests, so their runtime exposure needs confirmation. `tsx` and
`drizzle-kit` are now development dependencies and the worker image no longer contains esbuild. Existing release actions remain tag-pinned.

**Fix**

Resolve the `esbuild`/`css-what` advisories and the worker's critical Go-binary CVEs through supported
dependency updates, a smaller production install, or an explicit, reviewed override. Add runtime-only
filtering and a high/critical gate once the dependency graph and lockfile semantics are verified. Scan
every deployed image, generate SBOMs, and make alert triage/remediation SLAs explicit.

## Google OAuth verification checklist

- [ ] Use an External production Google Cloud project, separate from development/test, with current
      owner/editor and support contacts.
- [ ] Verify ownership of **every** authorized domain through Search Console, including the homepage,
      privacy policy, and redirect-URI domains.
- [ ] Publish a public homepage on that verified domain. It must describe Jobfill and link to the exact
      privacy-policy URL configured in the OAuth consent screen. The current public pages exist at
      `/en` and `/de`, but no privacy-policy link was found in
      [the landing page](../web/app/%28site%29/[locale]/page.tsx).
- [ ] Publish the hosted operator's privacy policy on the homepage domain and link it from the consent
      screen and in-product notice. [PRIVACY.md](../PRIVACY.md) is a useful source, but is currently a
      self-hosted-oriented repository document, not a verified hosted URL.
- [ ] Configure app name, logo, support email, developer contacts, homepage, privacy policy, optional
      terms, authorized domains, and the exact requested scopes in the consent screen.
- [ ] Use HTTPS redirect URIs for `/api/auth/callback/google` and `/api/gmail/callback`, matching
      `BETTER_AUTH_URL`; remove development URIs from the production client.
- [ ] Submit detailed scope justification (draft below).
- [ ] Record an English-language demo video showing the same production app/branding, the complete
      consent screen with `gmail.readonly`, affirmative consent, connection, first sync, owner
      confirmation, and how mail is used. Do not show unrelated real mail.
- [ ] Show the disconnect/revocation and deletion experience, and the optional model-provider choice.
- [ ] Complete brand verification, restricted-scope review, and the annual CASA assessment/LOV when Google
      initiates it. Revalidate annually.

## Draft `gmail.readonly` scope justification

> Jobfill is a personal job-application tracker. After the owner explicitly connects Gmail, it uses
> `https://www.googleapis.com/auth/gmail.readonly` to read incoming job-related messages so it can find
> application receipts, interview invitations, offers, and rejections, suggest missing applications, and
> show replies on the owner's job list. The initial sync searches the previous 12 months, and subsequent
> syncs use Gmail history and inbox notifications. Results are suggestions: Jobfill never sends,
> modifies, or deletes Gmail messages, and a job or job-status change requires the owner's confirmation.
>
> We request `gmail.readonly` because the required user-facing features depend on discovering and reading
> message content across the owner's existing mailbox, including threads started before Jobfill was
> installed. Narrower Gmail scopes do not provide the message list/history/content access needed for this
> functionality; metadata-only access would not let Jobfill identify the application, company, role, or
> reply status. We do not request write, send, delete, or administrative Gmail scopes.
>
> Jobfill filters out sent mail, chats, promotions, and social categories. Non-matching mail is not stored
> as message content; its cache row keeps the message ID and sync timestamps. Job-related message content
> is cached to support matching and review, with a stated 12-month retention policy. The refresh token is encrypted at rest. Disconnecting stops the Gmail watch,
> revokes the token with Google, and removes the connection/cache; job-linked email excerpts follow the
> separate job-deletion behavior disclosed in the privacy policy. Classification defaults to local word
> matching. If the owner opts into a model provider, only job-related message content is sent to that
> provider for classification, as disclosed before the choice. Google user data is not sold, used for
> advertising, or used to train Jobfill models, and use/transfer follows the Google API Services User Data
> Policy, including Limited Use.

Before submitting, reconcile the retention sentence with the implementation gap in section 6 and add the
hosted operator's exact deletion/backup/processor disclosures. Do not claim controls that are only planned.

## Local verification baseline

Run on 2026-12-11:

| Check | Result |
| --- | --- |
| Gitleaks 8.30.1 full history | 75 commits scanned; one historical `linkedin-client-id` rule hit was reviewed as an imported code identifier, not a credential, and narrowly allowlisted; rerun found no leaks |
| Root `pnpm audit --prod` | Exit 1; one moderate `esbuild` advisory, no high/critical production findings |
| `web/` `pnpm audit --prod` | Exit 1; the same one moderate `esbuild` advisory |
| OSV-Scanner 2.7.1 on `pnpm-lock.yaml` | Exit 1; 484 packages scanned, four moderate advisories across `esbuild` and `css-what`, no high/critical |
| Docker web and worker target builds | Both succeeded |
| Trivy 0.69.3, web image, fixed critical vulnerabilities | Exit 0; no critical findings |
| Trivy 0.69.3, worker image, fixed critical vulnerabilities | Exit 1 before the worker bundle (three critical findings in two esbuild Go binaries); exit 0 after |
| `actionlint` 1.7.12 on `security.yml` | Exit 0 |
| YAML parse of security workflow and Dependabot config | Passed |
| Root `pnpm typecheck` | Exit 0 |
| Root `pnpm test` | Exit 0; 10 files, 111 tests passed |
| `web/` `pnpm typecheck` | Exit 0 |
| `web/` `pnpm test` | Exit 0; 7 files, 126 tests passed |

Not verified locally: CodeQL execution/SARIF upload, OSV-Scanner action execution/SARIF upload, GitHub
permissions on a real run, production proxy/TLS/headers, Google Cloud configuration, domain verification,
deployed secret handling, backup restoration, and assessor-specific scope. CI must run on GitHub to close the remaining gaps.
