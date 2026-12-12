# Jobfill web app

The home for your job list: what needs you today, the board, and one page per job.

For a VPS or Raspberry Pi, follow the [production deployment guide](DEPLOY.md).

## Run it locally

```
cp web/.env.example web/.env.local   # then fill it in; DEV_SKIP_SIGN_IN=1 skips sign-in locally
pnpm install
cd web
pnpm db:up         # Postgres in Docker, on port 5434
pnpm db:migrate
pnpm dev           # http://localhost:3400
pnpm worker        # in a second terminal, for Gmail
```

`pnpm test` runs against an in-memory Postgres, so it needs no Docker.

## Use it from an MCP client

A local-only MCP server over stdio can search and read jobs, and add, edit or soft-delete one after
you confirm the exact change in your MCP client. It writes through the same transactions, revision
checks and duplicate rules as the app. It has no network listener, returns no Gmail, profile or
resume data, and refuses every write when the client cannot ask you first. Setup, tools and the
client configuration are in [MCP.md](MCP.md).

`pnpm e2e` in the repository root loads the built extension into Chromium and runs it against this app. It starts a
throwaway Postgres (`postgres:17-alpine`) and `next dev` on free ports, so it needs Docker, leaves your dev database
alone and removes what it started. It builds the extension if `dist/chrome-mv3` is missing, and needs Playwright's
browser once (`pnpm exec playwright install chromium`) or `E2E_CHROMIUM=/usr/bin/chromium`. Stop `pnpm dev` in `web/`
first, since Next allows one dev server per checkout. Failures leave traces and screenshots in `e2e/output`.

## Schedule follow-ups, deadlines and interviews

**Schedule** on a job's page keeps that job's follow-up, application deadline and interview. An
interview takes a time of day; the other two are date-only. Notes are optional. An open item can be
edited, marked **Done** or deleted; a done item can be reopened or deleted.

Today lists open items from every overdue one through the next seven days, grouped as **Overdue**,
**Today** and **Next 7 days**; a row opens its job. An item leaves that list once you mark it done,
and every item for a job leaves when the job is deleted, rejected or withdrawn.

These items are web-only: they are not synced to the extension, and none of them changes a job's
status. Jobfill sends no email or push notification about them, so Today is the reminder.
[lib/activities.ts](lib/activities.ts) holds the window and the queries.

## Analytics

**Analytics** counts the applications you sent in a date range and how far those jobs got. It opens
on the last 12 weeks; **From** and **To** choose another range and **Show** applies it. Weeks run
Monday to Sunday in the time zone the app uses, and the end date can't be after today. A range
longer than a year is shortened to its last 366 days; a range the page can't read falls back to
those 12 weeks.

- **Weekly applications** counts what you sent in each week of the range, so a week at either edge
  only counts the days that fall inside it.
- **What came back** shows Sent, Heard back, Interviewed and Offers, each as a share of Sent.

All of it comes from the status changes you confirmed, not from email replies. Each job counts once:
heard back means it ever reached interviewing, offer or rejected; interviewed includes offers, and
a rejection alone isn't an interview. Jobs you never sent and deleted jobs stay out. See
[lib/analytics.ts](lib/analytics.ts).

## Posting text and recruiter contacts

A job's page also keeps the posting's text and its recruiter contacts, typed or pasted by hand:
nothing is scraped from the posting, and a contact only ever becomes a mail draft. A contact is a
name, a role and an email; a name or an email is enough, and a role on its own is refused. Jobfill
keeps up to 20,000 characters of posting text and 20 contacts per job.

Like the schedule, these are web-only: they are not synced to the extension and never change a
job's status. [lib/job-reference.ts](lib/job-reference.ts) holds the limits and validation, and
[lib/references.ts](lib/references.ts) reads and saves them.

## Connect Gmail

A worker runs next to the web app and keeps it up to date with Gmail:

- Gmail pushes a note to a Pub/Sub topic whenever the inbox changes. The worker receives it over
  a streaming connection, so nothing needs to reach your machine from the internet.
- It then reads Gmail's change history for exactly the messages that arrived, downloads each one
  once, and files job emails. Open pages refresh by themselves.
- It checks hourly in case a note was missed. After more than a week offline, when Gmail no
  longer has the history, it searches for job emails since the last check instead.
- On first connect it reads the last 12 months, 20 emails at a time, newest mail first.

Job emails are kept for 12 months, so adding or renaming a job matches its older replies without
asking Gmail again. Other mail is remembered by id only. Matches appear on Today, and no status
changes until you confirm.

Replies about companies that aren't on the board yet, such as a receipt or a rejection, appear on
Today under **Found in your email**, grouped by company with a guessed name and role
([lib/guess.ts](lib/guess.ts)). Check the name and click **Add as applied** (or **Add as rejected**):
the job is added at the stage its latest email shows, dated from the first one. **Review emails**
opens every message in the card in place, newest first, marks the one that sets the stage, and flags
any message word matching reads differently. Each message links to Gmail in a new tab. If Gmail
doesn’t open the message directly, **Search Gmail** looks it up by subject and sender when available.

### Working through a pile

Every list can be handled in bulk. Tick a row (or shift-click to tick a range) and a bar appears with
what you can do to the selection; **Escape** clears it, and **Ctrl or Cmd+A** picks everything in the
list when focus is in it. Select all follows the search on the Jobs board.

- **Replies to check:** *Accept N* files each reply under the job and status shown on its own card,
  so it is your confirmation, not a guess. A reply with no job chosen, or one word matching reads
  differently, is left for you to check one by one. *Ignore N* sets them aside.
- **Found in your email:** *Add N* uses the company and role as they are in each card; *Ignore N*.
  Cards with no company, or that word matching disputes, are left alone.
- **Jobs board:** move the selection to a status, mark it rejected, or delete it. Dragging one of
  several selected cards moves them all. Found rejections can be added or ignored together.
- Each bulk action says what it did and offers **Undo** for 10 seconds. Undoing a delete restores
  the jobs, and the extension picks them up on its next sync.
- Sections on Today, the board's columns (on wide screens) and the Withdrawn list fold, and stay
  folded in that browser. A job's email history opens and closes with one button.

The bulk actions are in [lib/bulk.ts](lib/bulk.ts), checked and size-capped (500) in
[lib/bulk-actions.ts](lib/bulk-actions.ts). They run in one transaction through the same functions as
the single actions, so job revisions and extension sync work unchanged.

Run it with `pnpm worker` in `web/`, next to `pnpm dev`. Settings says when it isn't running.

### Google Cloud setup

1. In [Google Cloud](https://console.cloud.google.com), create a project and enable the **Gmail API**.
2. Under **Google Auth Platform**, choose External and add yourself as a test user. Then publish
   the app: while it's in Testing, Google asks you to connect again every 7 days. Publishing needs
   a home page and a privacy policy link; this repo's [PRIVACY.md](../PRIVACY.md) works.
3. Create an OAuth client of type **Web application** with these redirect addresses:
   `http://localhost:3400/api/gmail/callback` and `http://localhost:3400/api/auth/callback/google`.
4. Put its ID and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `web/.env.local`.
5. In Cloud Shell, create the topic, let Gmail publish to it, and give the worker its own account
   that can only read the subscription:

   ```sh
   gcloud services enable pubsub.googleapis.com
   gcloud pubsub topics create gmail-events
   gcloud pubsub topics add-iam-policy-binding gmail-events \
     --member=serviceAccount:gmail-api-push@system.gserviceaccount.com --role=roles/pubsub.publisher
   gcloud pubsub subscriptions create jobfill-worker --topic=gmail-events --ack-deadline=60
   gcloud iam service-accounts create jobfill-worker
   gcloud pubsub subscriptions add-iam-policy-binding jobfill-worker \
     --member=serviceAccount:jobfill-worker@PROJECT_ID.iam.gserviceaccount.com --role=roles/pubsub.subscriber
   gcloud iam service-accounts keys create key.json \
     --iam-account=jobfill-worker@PROJECT_ID.iam.gserviceaccount.com
   ```

6. Save `key.json` as `web/.secrets/pubsub-key.json` (ignored by git), delete it from Cloud Shell,
   and set `GMAIL_TOPIC`, `PUBSUB_SUBSCRIPTION` and `GOOGLE_APPLICATION_CREDENTIALS` as in
   `.env.example`.
7. In the app, open Settings and click **Connect Gmail**. Google warns that the app is unverified,
   which is expected for your own app.

Jobfill asks only for `gmail.readonly`, and stores the refresh token encrypted with a key derived
from `BETTER_AUTH_SECRET`. Changing that secret means connecting Gmail again.

### How emails are matched

An email has to mention a company on your list, in the sender, subject or text. Then the sorter
chosen in Settings decides whether it's a rejection, offer, interview or receipt:

- **Word matching** (default): the first phrase found in [lib/keywords.ts](lib/keywords.ts)
  decides. Add phrases there when one gets missed.
- **Jev**, [TypeSafe's](https://docs.typesafe.ai) decision model: picks one kind and says how
  sure it is. Set `TYPESAFE_API_KEY`. An `OPENCODE_API_KEY` from OpenCode Go works too.
- **A chat model** from any OpenAI-compatible API: set `AI_MODEL`, and `AI_BASE_URL` and
  `AI_API_KEY` unless you use OpenCode Go.

A model also sets aside emails that only mention the company, such as newsletters. Those are
kept as ignored, so they aren't sent to the model again. When the model can't be reached, word
matching takes over for that email. Only emails naming a company on your list are sent to it.
