# Jobfill web app

The home for your job list: what needs you today, the board, and one page per job.

## Run it

```
cp web/.env.example web/.env.local   # then fill it in; DEV_SKIP_SIGN_IN=1 skips sign-in locally
pnpm install
cd web
pnpm db:up         # Postgres in Docker, on port 5434
pnpm db:migrate
pnpm dev           # http://localhost:3400
```

`pnpm test` runs against an in-memory Postgres, so it needs no Docker.

## Connect Gmail

n8n reads Gmail every 10 minutes and posts job emails to `/api/ingest/email`. The web app
sorts them, matches them to a job, and lists them on Today. It never changes a status until
you confirm.

1. Run `n8n/setup.sh` (Linux), then open http://localhost:5678 and create the n8n owner account.
2. In [Google Cloud](https://console.cloud.google.com), create a project and enable the **Gmail API**.
3. Under **Google Auth Platform**, set the audience to External and **publish the app**. Left in
   Testing, Google disconnects it every 7 days.
4. Create an OAuth client of type **Web application**. For the redirect address, copy the one shown
   in n8n under Credentials, **Gmail, read only**.
5. Paste the client ID and secret into that n8n credential and click **Sign in with Google**.
   Google warns that the app is unverified, which is expected for your own app.
6. In n8n, open **Jobfill: Gmail replies**, click **Run now** to test, then **Publish**.

Running `setup.sh` again reloads the workflow, so publish it again afterwards.

Keep the credential's scope at `gmail.readonly`. n8n's default would let it delete mail.
Set `ANTHROPIC_API_KEY` to have emails sorted for you.
