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

- Extension: popup on the current tab (fill, open the field panel, mark applied, save for
  later), a field-by-field panel injected into the job page and opened on request from the popup
  or the fill message, and a dashboard page (Applications, Profile, Saved answers, Tools, Backup
  and settings).
- Web app: Today (replies to check, the schedule — follow-ups, application deadlines and
  interviews that are overdue, due today or in the next seven days — waiting to hear with a 14-day
  follow-up threshold, in conversation, not sent yet, and Found in your email: past applications
  discovered in the last 12 months of mail, added to the board when the owner confirms), Jobs board
  (To send, Applied, Interviewing, Offer, Rejected, and a collapsible Withdrawn section),
  job page (status, schedule, timeline of status changes and emails, editable details), Analytics
  (applications per week and what came back, for a chosen range), Add job, Settings
  (browser device tokens, import extension backup, Gmail state, sign out), Google sign-in limited to
  the owner.
- The worker watches Gmail, receives notifications over a Pub/Sub streaming connection and
  reads Gmail history to catch up. Replies are sorted by word matching or, if chosen in Settings,
  by Jev (TypeSafe’s decision model) or another model. Rejections found in mail appear in the
  Rejected column.
- The web app and worker can run on a VPS or a 64-bit Raspberry Pi. The browser uses the server’s
  HTTPS address to sync. Setup and releases (Docker Compose, Cloudflare Tunnel, tag-driven
  images on GHCR) are in [web/DEPLOY.md](web/DEPLOY.md).

## Capabilities and Constraints

- Statuses: saved, filled (form filled, not sent), applied, interviewing, offer, rejected, withdrawn.
- Scheduling is web-only: a follow-up, an application deadline or an interview belongs to one job
  and appears on Today from its overdue day through the next seven days, leaving once it is done or
  the job is rejected or withdrawn. Completing, reopening, rescheduling or deleting one is the
  owner's own act; it never changes the job's status, never sends a reminder outside the app, and is
  not synced to the extension.
- Analytics counts the applications sent inside a range the owner picks (the last 12 weeks by
  default) and how far those jobs got, from the status changes the owner confirmed, not from email.
  Weeks follow the owner's time zone; jobs never sent and deleted jobs stay out.
- Posting text and recruiter contacts are typed or pasted by the owner and kept with the job;
  nothing is scraped, and no contact is ever messaged automatically.
- Extension backups include the profile and resume. Sync and web imports send only the job list.
- The panel covers the page's own form: its field list, value copy, jump to field and Last fill
  summary leave embedded frames alone. Last fill holds labels and sources in memory for the page
  and drops them when the panel closes; it never holds values and is not stored or synced.
- The LinkedIn job highlighter is off until the owner turns it on in Tools. It marks jobs on
  linkedin.com/jobs that were applied to or rejected, or possibly so by title or company, and can
  open the job in the web app when sync is on.
- Web app: Next.js, Postgres via Drizzle. Extension: WXT, React. Shared types and UI live in `src/`.

## What syncs

- Sync carries, per job, only: id, company, title, location, url, urlKey, source, status, appliedAt, createdAt,
  updatedAt, notes and the status history (status and time), plus deletes. Profile, resume, saved answers,
  settings and the values filled into a job page never sync, and posting text, contacts, the schedule
  and email stay web-only.
- A change that can't be sent stays in this browser, and sync settings name its job until a later change to it
  gets through.
- [src/lib/sync-contract.ts](src/lib/sync-contract.ts) pins these keys: widening them needs this section updated
  in the same PR.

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
