## What and why

<!-- One or two sentences. Name the issue as "Refs #N" until every criterion below is done. -->

## Acceptance criteria

One row per `- [ ]` criterion in the issue. Mark Done with ✅ (done) or ❌ (not done), and name where and which test. A criterion that is stubbed, partial or skipped is ❌.

| Criterion | Done | Where | Test |
| --- | --- | --- | --- |
|  |  |  |  |

## Verification

Commands you ran on this head, with exit codes and the counts they printed. Say which required checks you did not run, and why.

| Command | Exit code | Result |
| --- | --- | --- |
|  |  |  |

## Data

Does this change what data leaves the browser or what syncs between the extension and server? yes/no
<!-- If yes: PRODUCT.md updated in this PR (the sync-boundary check fails otherwise). -->

New column/table derived from existing data? yes/no — if yes, the migration backfills it and a migration test proves it
<!-- Required when the PR adds a web/drizzle/*.sql file with CREATE TABLE or ADD COLUMN: answer "yes, backfilled in <migration>, tested in <test>" or "no". Without a backfill every existing row looks new after deploy. -->

## Closing the issue

Use `Closes #N` only when every criterion above is ✅. Otherwise use `Refs #N`. A PR with `Closes #N` fails the closing-keyword check while any of the issue's `- [ ]` criteria is not marked done in the table.
