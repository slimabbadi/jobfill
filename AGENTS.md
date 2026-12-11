# Jobfill

- Read [PRODUCT.md](PRODUCT.md) for owner confirmation, Gmail, and sync constraints. Read [DESIGN.md](DESIGN.md) before UI work.
- Use SQL counts for badges, and select only the columns a list or batch consumes. Pin important query counts in [web/tests/data.test.ts](web/tests/data.test.ts). For growing tables, compare `EXPLAIN (ANALYZE, BUFFERS)` on seeded Postgres and verify new indexes through the Drizzle migrations.
- Use `writeJobs` before taking email row locks when one owner action writes both jobs and emails. Check rollback on a failing write so the board and inbox commit together.
- Handle background promise failures where the work is launched. Release timers, listeners and connections on error, cancellation and abort to keep retries bounded.
- Run the [extension size check](scripts/check-extension-size.mjs) after changing browser dependencies. Keep dev tooling and package manager caches out of the worker image. CI checks the bundle and the worker image.
