import { expect, it } from 'vitest';
import { closedIssues, closingProblems, migrationProblem, openCriteria, schemaMigrations, SYNC_FILES, SYNC_MESSAGE, syncBoundaryProblem, unmetCriteria } from '../scripts/pr-guards.mjs';
import { existsSync } from 'node:fs';

const issue = `## Goal
Stop losing replies.

## Acceptance criteria
- [ ] Sync retries after a failure
- [ ] **Undo** restores only what the action changed
- [x] Already shipped criterion
* [ ] The panel covers \`role=combobox\` widgets
- not a checkbox
`;

it('fails when a sync file changes without PRODUCT.md, naming the files, and passes with it', () => {
  for (const file of SYNC_FILES) {
    expect(syncBoundaryProblem(['README.md', file])).toContain(SYNC_MESSAGE);
    expect(syncBoundaryProblem([file, 'PRODUCT.md'])).toBeUndefined();
  }
  expect(syncBoundaryProblem(['src/lib/sync-protocol.ts', 'tests/sync.test.ts'])).toContain('src/lib/sync-protocol.ts');
  expect(syncBoundaryProblem(['src/lib/store.ts', 'README.md', ''])).toBeUndefined();
  expect(syncBoundaryProblem([])).toBeUndefined();
});

it('watches files that exist, so a rename cannot silently disarm the guard', () => {
  for (const file of SYNC_FILES) expect(existsSync(file), file).toBe(true);
});

it('finds the issues a PR body closes, ignoring comments and other repositories’ keywords', () => {
  expect(closedIssues('Closes #19')).toEqual([19]);
  expect(closedIssues('fixes #4, resolved #5\nCLOSED: #6 and refs #7')).toEqual([4, 5, 6]);
  expect(closedIssues('Closes #19 and Fixes #19')).toEqual([19]);
  expect(closedIssues('<!-- Use Closes #19 only when every criterion is done -->\nRefs #19')).toEqual([]);
  expect(closedIssues('Closes #N when done; discloses #3; fixes the #4 bug')).toEqual([]);
  expect(closedIssues('<<!-- x -->!-- Closes #5 -->')).toEqual([]);
  expect(closedIssues('')).toEqual([]);
});

it('ignores closing keywords in inline code and fenced blocks, and still matches plain text around them', () => {
  expect(closedIssues('The check fails on `Closes #19` in a PR body')).toEqual([]);
  expect(closedIssues('Quoted ``Fixes #20`` and `Resolves #21`.')).toEqual([]);
  expect(closedIssues('```\nCloses #19\n```')).toEqual([]);
  expect(closedIssues('Before\n~~~md\nFixes #4\n~~~\nAfter')).toEqual([]);
  expect(closedIssues('```text\nCloses #19\nnever closed')).toEqual([]);
  expect(closedIssues('  ```\nCloses #19\n  ```\nFixes #7')).toEqual([7]);
  expect(closedIssues('`code` then Closes #8, and `Fixes #9`')).toEqual([8]);
  expect(closedIssues('```\nCloses #19\n```\nCloses #20\n```\nFixes #21\n```')).toEqual([20]);
  expect(closedIssues('a ` stray tick\nCloses #5')).toEqual([5]);
});

it('reads only unticked boxes from the issue as criteria', () => {
  expect(openCriteria(issue)).toEqual([
    'Sync retries after a failure',
    '**Undo** restores only what the action changed',
    'The panel covers `role=combobox` widgets',
  ]);
  expect(openCriteria('<!-- - [ ] hidden -->\n- [ ]no space')).toEqual([]);
});

it('accepts a criterion only when its own line is marked ✅ or [x]', () => {
  const done = [
    '| Criterion | Done | Where | Test |',
    '| --- | --- | --- | --- |',
    '| Sync retries after a failure | ✅ | src/lib/sync-client.ts | tests/sync.test.ts |',
    '| Undo restores only what the action changed | ✅ | a.ts | a.test.ts |',
    '- [x] The panel covers `role=combobox` widgets',
  ].join('\n');
  expect(unmetCriteria(issue, done)).toEqual([]);

  // Missing, stubbed or merely mentioned criteria are unmet.
  expect(unmetCriteria(issue, '| Sync retries after a failure | ✅ | a | b |')).toEqual([
    '**Undo** restores only what the action changed',
    'The panel covers `role=combobox` widgets',
  ]);
  expect(unmetCriteria(issue, done.replace('| ✅ | src/lib', '| ❌ not done | src/lib'))).toEqual(['Sync retries after a failure']);
  expect(unmetCriteria(issue, done.replace('- [x] The panel', '- [ ] The panel'))).toEqual(['The panel covers `role=combobox` widgets']);
  expect(unmetCriteria('- [ ] Alpha', '| Alpha | ✅ not done |')).toEqual(['Alpha']);
  expect(unmetCriteria(issue, 'Everything is ✅ and done, trust me.')).toHaveLength(3);
  // A ✅ on another line does not carry over, and a criterion in a comment does not count.
  expect(unmetCriteria('- [ ] Alpha\n- [ ] Beta', '✅ Alpha\nBeta\n<!-- ✅ Beta -->')).toEqual(['Beta']);
});

it('matches criteria case-insensitively and through markdown decoration', () => {
  expect(unmetCriteria(issue, [
    '✅ sync RETRIES after a failure',
    '✅ `Undo` restores only what the action changed',
    '✅ The panel covers role=combobox widgets',
  ].join('\n'))).toEqual([]);
});

it('reports every closed issue with unmet criteria, and skips issues it cannot read or that are PRs', async () => {
  const bodies = new Map<number, string | undefined>([[19, issue], [20, '- [ ] Only one'], [21, undefined], [22, 'No boxes here']]);
  const read = async (number: number) => bodies.get(number);

  const none = await closingProblems('Closes #19\nCloses #20', async () => '');
  expect(none).toEqual([]);

  const problems = await closingProblems('Closes #19, fixes #20, closes #21, closes #22\n| Only one | ✅ |', read);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('closes #19');
  expect(problems[0]).toContain('  - Sync retries after a failure');
  expect(problems[0]).toContain('Refs #19');

  expect(await closingProblems('Refs #19', read)).toEqual([]);
});

const migrations: Record<string, string> = {
  'web/drizzle/0017_new_table.sql': 'CREATE TABLE "job_notes" ("id" text PRIMARY KEY);',
  'web/drizzle/0018_new_column.sql': 'ALTER TABLE "jobs" ADD COLUMN "seen_at" timestamp;',
  'web/drizzle/0019_index.sql': 'CREATE INDEX "jobs_seen" ON "jobs" ("seen_at");',
  'web/drizzle/0020_commented.sql': '-- ADD COLUMN later\nCREATE INDEX "x" ON "jobs" ("id");',
  'web/drizzle/meta/0017_snapshot.json': '{"CREATE TABLE": 1}',
};
const read = (file: string) => migrations[file] ?? '';
const answered = (line: string) => `Done.\n\n${line}\n\n## Closing the issue`;

it('finds only migrations that add a table or column, ignoring indexes, comments and snapshots', () => {
  expect(schemaMigrations(Object.keys(migrations), read)).toEqual([
    'web/drizzle/0017_new_table.sql', 'web/drizzle/0018_new_column.sql',
  ]);
  expect(schemaMigrations(['web/lib/x.sql', 'web/drizzle/0017_new_table.sql.bak'], () => 'CREATE TABLE a')).toEqual([]);
});

it('fails a PR that adds a table or column and leaves the derived-data line unanswered', () => {
  const file = ['web/drizzle/0017_new_table.sql'];
  const template = 'New column/table derived from existing data? yes/no — if yes, the migration backfills it and a migration test proves it';
  for (const body of ['', 'No answer here', answered(template), answered('New column/table derived from existing data?'),
    '<!-- New column/table derived from existing data? no -->']) {
    expect(migrationProblem(file, read, body), body).toContain('web/drizzle/0017_new_table.sql');
  }
  expect(migrationProblem(file, read, answered('New column/table derived from existing data? yes')))
    .toContain('without naming the backfill');
});

it('passes with "no", or "yes" naming the backfill, and when no migration adds a table or column', () => {
  const file = ['web/drizzle/0018_new_column.sql'];
  for (const line of ['New column/table derived from existing data? no',
    'New column/table derived from existing data? **No**, it starts empty',
    'new column/table derived from existing data? Yes — backfilled in 0018_new_column.sql, tested in web/tests/data.test.ts']) {
    expect(migrationProblem(file, read, answered(line)), line).toBeUndefined();
  }
  expect(migrationProblem(['web/drizzle/0019_index.sql', 'README.md'], read, '')).toBeUndefined();
  expect(migrationProblem([], read, '')).toBeUndefined();
});
