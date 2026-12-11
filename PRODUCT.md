# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person: the owner, running their own job search. They apply to many jobs, often German and
English postings side by side, and need to know at a glance what needs them today.

## Product Purpose

Jobfill has two parts. The browser extension fills application forms from details saved once and
tracks every job applied to, with all data kept in the browser. The private web app is the home for
the job list: what needs attention today, a board of every job, and one page per job. Success is
never losing track of an application or missing a reply.

## Positioning

Local-first and private: no AI in the extension, no account, no limits. The web app is single-owner
and reads Gmail only to suggest status changes; a job's status changes only when the owner confirms.

## Operating Context

- Extension: popup on the current tab (fill, mark applied, save for later), an injected side panel
  on job sites, and a dashboard page (Applications, Profile, Saved answers, Backup and settings).
- Web app: Today (replies to check, waiting to hear with a 14-day follow-up threshold, in
  conversation, not sent yet), Jobs board (To send, Applied, Interviewing, Offer, plus Closed),
  job page (status, timeline of status changes and emails, editable details), Add job, Settings
  (import extension backup, Gmail state, sign out), Google sign-in limited to the owner.
- n8n reads Gmail every 10 minutes and posts job emails to the web app.

## Capabilities and Constraints

- Statuses: saved, filled (form filled, not sent), applied, interviewing, offer, rejected, withdrawn.
- The extension backup carries profile and resume; only the job list is uploaded to the web app.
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
