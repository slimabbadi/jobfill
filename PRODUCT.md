# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person: the owner, running their own job search. They apply to many jobs, often German and
English postings side by side, and need to know at a glance what needs them today.

## Product Purpose

Jobfill has two parts. The browser extension fills application forms from details saved once and
tracks every job applied to. It keeps data in the browser by default and can sync jobs to the
owner’s server. The private web app is the home for the job list: what needs attention today, a board of every job, and one page per job. Success is
never losing track of an application or missing a reply.

## Positioning

Local-first and private: the extension works without a server or an account. When sync is on,
the web app’s PostgreSQL database holds the shared job list. The web app is single-owner and reads Gmail only to suggest status changes; a job's status changes only when the owner confirms.

## Operating Context

- Extension: popup on the current tab (fill, mark applied, save for later), an injected side panel
  on job sites, and a dashboard page (Applications, Profile, Saved answers, Backup and settings).
- Web app: Today (replies to check, waiting to hear with a 14-day follow-up threshold, in
  conversation, not sent yet, and Found in your email: past applications discovered in the last
  12 months of mail, added to the board when the owner confirms), Jobs board (To send, Applied, Interviewing, Offer, Rejected, and a
  collapsible Withdrawn section),
  job page (status, timeline of status changes and emails, editable details), Add job, Settings
  (browser device tokens, import extension backup, Gmail state, sign out), Google sign-in limited to the owner.
- The worker watches Gmail, receives notifications over a Pub/Sub streaming connection and
  reads Gmail history to catch up. Replies are sorted by word matching or, if chosen in Settings,
  by Jev (TypeSafe’s decision model) or another model. Rejections found in mail appear in the
  Rejected column.
- The web app and worker can run on a VPS or a 64-bit Raspberry Pi. The browser uses the server’s
  HTTPS address to sync. Setup and releases (Docker Compose, Cloudflare Tunnel, tag-driven
  images on GHCR) are in [web/DEPLOY.md](web/DEPLOY.md).

## Capabilities and Constraints

- Statuses: saved, filled (form filled, not sent), applied, interviewing, offer, rejected, withdrawn.
- Extension backups include the profile and resume. Sync and web imports send only the job list.
- Web app: Next.js, Postgres via Drizzle. Extension: WXT, React. Shared types and UI live in `src/`.

## Brand Commitments

- Name: Jobfill. Plain, direct, second-person copy ("Your jobs couldn't be loaded").
- Both the web app and the extension are dark only, in a SaaS product register whose polish
  matches Linear and the Vercel dashboard (confirmed by the owner, 2026-12-11).

## Evidence on Hand

No testimonials, metrics or customers exist; none should be invented.

## Product Principles

- Show what needs the owner now before anything else.
- Never change data on the owner's behalf without confirmation.
- Keep personal data local unless the owner chooses to move it.
