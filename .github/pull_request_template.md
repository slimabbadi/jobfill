## What and why

<!-- One or two sentences. Name the issue as "Refs #N" until every criterion below is done. -->

## Acceptance criteria

One row per `- [ ]` criterion in the issue. Copy the criterion's text verbatim from the issue into its own cell. Mark Done with ✅ (done) or ❌ (not done), and name where and which test. A criterion that is stubbed, partial or skipped is ❌. The check reads the Done column only.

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
<!-- If yes: the "What syncs" section of PRODUCT.md updated in this PR (the sync-boundary check fails otherwise). -->

New column/table derived from existing data? yes/no — if yes, the migration backfills it and a migration test proves it
<!-- Required when the PR adds a web/drizzle/*.sql file that creates a table or adds a column. Replace "yes/no — …" with "no" or "yes, backfilled in <migration file this PR adds>, tested in <test>". Without a backfill every existing row looks new after deploy. Migrations already on the base branch can't be edited. -->

Changing the PR guards (scripts/pr-guards.mjs, the pr-guards workflow, this template, CODEOWNERS)? Add a line `Guard change acknowledged: <why>` here; the owner reviews it.

## Closing the issue

Use `Closes #N` only when every criterion above is ✅. Otherwise use `Refs #N`. A PR with `Closes #N` fails the closing-keyword check while any of the issue's `- [ ]` criteria is not marked done in the table.
