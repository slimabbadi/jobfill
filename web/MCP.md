# Jobfill MCP server

A local-only [MCP](https://modelcontextprotocol.io) server over **stdio**. It lets an MCP client
search and read jobs, and add, edit or soft-delete one, through the same domain functions,
transactions and revision checks as the web app. It opens no network listener and has no
authentication of its own: it runs on the owner's machine with the database credentials, so keep it
local.

> **Use a local database.** The server writes to whatever `DATABASE_URL` names. Pointing it at a
> shared or production database would let a model read and change that data after an in-app
> confirmation. There is no second owner check.

## Run it

```sh
cd web
pnpm install            # the MCP SDK is a dev dependency
pnpm db:up              # Postgres on 127.0.0.1:5434, if it is not running
pnpm db:migrate
pnpm mcp                # speaks MCP on stdin/stdout; status goes to stderr
```

`pnpm mcp` loads `web/.env.local` when it exists (the same file `pnpm dev` uses) and needs
`DATABASE_URL`. It checks the database and the `jobs` table before the MCP handshake, and exits
with a message on stderr if either is missing.

### Client configuration

An MCP client launches the server as a child process. Use the wrapper with an absolute path; it
finds the repository itself, so it works whatever directory the client starts in:

```json
{
  "mcpServers": {
    "jobfill": {
      "command": "/absolute/path/to/jobfill/web/scripts/mcp",
      "env": { "DATABASE_URL": "postgres://jobfill:jobfill@127.0.0.1:5434/jobfill" }
    }
  }
}
```

`DATABASE_URL` can come from the client environment or from `web/.env.local`; the environment wins.
Use `scripts/mcp` rather than `pnpm mcp` in a client configuration: pnpm can write its own lines to
stdout, which belongs to the MCP protocol.

Run `pnpm dev` in `web/` alongside it if you want to see changes on the board. Writes bump the same
job revision the extension sync reads, so normal sync applies.

## Tools

| Tool | Access | What it does |
| --- | --- | --- |
| `search_jobs` | read | Find live jobs by company, role or location, optionally by status. At most 50 compact rows, newest first, with `hasMore`. Notes are not included. |
| `get_job` | read | One live job with its notes, up to 100 status events, its current `revision`, duplicate candidates and validation issues. |
| `add_job` | write | Adds a job after confirmation. Company or role is required; a duplicate link or company-and-role is refused. |
| `edit_job` | write | Changes only the details supplied (company, role, location, link, notes, date sent) after confirmation. Requires the current `revision`; the status is not edited here. |
| `delete_job` | write | Soft-deletes after confirmation. Requires the current `revision`; the row, history and matched emails stay in the database, and the deletion syncs to the extension. |

Reads never touch Gmail, posting text, recruiter contacts, credentials, the profile or the resume.
There is no raw SQL tool and no way to widen the columns or tables a tool returns.

Duplicate candidates are read with a fixed limit and only the id, company, role and link key; the
tool never loads notes, mail or other columns to find them.

A failed tool returns a generic message, and its stderr line carries only the error class and, when
Postgres supplied one, its SQLSTATE code. Drizzle's message (which contains the SQL and its
parameters) and pg's connection detail are never logged.

`add_job` refuses a date sent with `saved` or `filled`, and records today when a sent status
arrives without a date. `edit_job` changes details and the date sent, never the status.

### Validation

`get_job` returns `issues` (severity `warning` or `notice`) and `duplicateCandidates`:

- missing company, role or posting link;
- a sent status without a date sent, or a date sent on a job that was not sent;
- a date sent or status event in the future;
- a date sent that disagrees with the first applied status by more than a day;
- no status history, or a latest status that disagrees with the job's status;
- another live job with the same link or the same company and role.

Warnings do not block a write by themselves. They are what the owner should look at before
confirming.

## Confirmation and stale writes

Every write calls MCP **elicitation**, so the client shows the exact change to the owner and asks
for an explicit yes:

- The client must advertise form elicitation support. If it does not (including a client that only
  supports URL elicitation), the write is refused with `unsupported` and nothing changes.
- The prompt shows every proposed value whole: notes are never clipped, and an edit shows the full
  old and new text. Job text is JSON-quoted, so a line break or a sentence inside a company name or
  note cannot pose as another line of the prompt.
- When `add_job` gets a sent status without a date, the prompt shows the date that will be stored:
  today, the same calendar day the app records for a new application.
- Declining, cancelling, closing the prompt, timing out, or accepting the form without ticking
  **Confirm** all leave the database untouched.
- A cancelled or timed-out request stops before the write, even if the answer arrives as the
  request is aborted.
- The agent cannot confirm its own write. No tool takes a `confirmed` argument; an extra
  `confirmed: true` in the arguments is ignored.
- `edit_job` and `delete_job` also require the `revision` from `get_job`. The revision is checked
  under the same row lock as the write. If the owner changed the job in the meantime, the tool
  returns `stale` with the current revision and changes nothing. Read the job again and retry.

The add path asks the same app checks before the prompt: a duplicate would be a no-op, so it is
refused without asking.

## Limits

- **No status changes.** `edit_job` changes details and the date sent only. Move a job between
  applied, interviewing, offer, rejected and so on with the status picker in Jobfill.
- **No Gmail.** The server never reads Gmail or runs reply matching. New mail is the worker's job;
  after adding or editing a job here, open and save it once in Jobfill if you want cached replies
  matched to it.
- **No bulk work.** One job per call; there are no posting-text, contact, schedule, import,
  analytics or settings tools.

## Testing

```sh
cd web
pnpm vitest run tests/mcp.test.ts
```

The suite runs the real MCP client and server over an in-memory transport against an isolated
PGlite database (migrations applied), covering the tool surface, bounded search, validation,
Gmail exclusion, confirmation refusal, confirmation timeout and mid-prompt abort, URL-only clients,
the exact prompt text, duplicate refusal, stale revisions, add/edit/delete and readback. It also
checks that a logged failure carries no SQL, parameters or credentials. One smoke test starts the
server as a real child process over stdio and performs a full add/edit/delete with confirmation.

## Notes for maintainers

- `mcp/main.ts` is the stdio entry point; `mcp/server.ts` registers the tools and owns the
  confirmation prompts; `lib/mcp/jobs.ts` holds the bounded reads and revision-checked writes;
  `lib/mcp/validation.ts` holds the checks; `lib/mcp/errors.ts` turns a failure into a log label
  with no query text or parameters.
- The dependency is in `web/devDependencies` and is imported only by `web/mcp`, so it stays out of
  the Next.js production image and the worker image. Do not import it from app routes.
