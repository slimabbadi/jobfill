# Jobfill

- Read [PRODUCT.md](PRODUCT.md) for owner confirmation, Gmail, and sync constraints. Read [DESIGN.md](DESIGN.md) before UI work.
- Use SQL counts for badges, and select only the columns a list or batch consumes. Pin important query counts in [web/tests/data.test.ts](web/tests/data.test.ts). For growing tables, compare `EXPLAIN (ANALYZE, BUFFERS)` on seeded Postgres and verify new indexes through the Drizzle migrations.
- Use `writeJobs` before taking email row locks when one owner action writes both jobs and emails. Check rollback on a failing write so the board and inbox commit together.
- Handle background promise failures where the work is launched. Release timers, listeners and connections on error, cancellation and abort to keep retries bounded.
- Run the [extension size check](scripts/check-extension-size.mjs) after changing browser dependencies. Keep dev tooling and package manager caches out of the worker image. CI checks the bundle and the worker image.

## Before you open a PR

Fill in the [PR template](.github/pull_request_template.md); `Closes #N` needs every criterion marked done, else `Refs #N`. CI checks that, that sync changes update the "What syncs" section of PRODUCT.md, that a new table or column answers the backfill question, that existing migrations are untouched, and that changes to the guards state why.

- Change only the surface a criterion names, and state before and after behaviour for shared paths.
- Undo or restore only what your action changed. Never overwrite input the owner made since.
- Implement every lifecycle end the spec names (navigation, abort, error) and test each.
- Build results from the operation's return value, not from stored status fields.
- Write at least one adversarial test per criterion. Never pin a behaviour change nobody asked for. Back every code comment and PR claim about behaviour with a test on the production path.
- New data: list every place it enters and leaves (sync push and pull, export, import, sanitizers on every write path, soft delete and undelete) and cover each. A table or column derived from existing rows needs a backfill in its migration and a test of it. [src/lib/sync-contract.ts](src/lib/sync-contract.ts) and `export completeness` in [web/tests/data.test.ts](web/tests/data.test.ts) fail when keys or columns are added without a decision. `tests/sync.test.ts` replays the queue in `tests/fixtures/sync-mutations.json` (never edit it) through the current loader and sender, so a new protocol field must be optional or come with a migration of stored queues. No test runs another release: check by hand that an older extension can still push to and pull from the new server.
- Jobs are soft-deleted (`markDeleted`). Test delete behaviour through the production path, never a hard `DELETE`.
- If the spec assumes something that does not exist, or would send new data to the server, stop and report.
