import { existsSync, globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  closedIssues, closingProblems, GUARD_FILES, GUARD_MESSAGE, guardChangeProblem, migrationProblem, openCriteria,
  schemaMigrations, SYNC_FILES, SYNC_MESSAGE, syncBoundaryProblem, unmetCriteria,
} from '../scripts/pr-guards.mjs';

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
  for (const file of [...SYNC_FILES, ...GUARD_FILES]) expect(existsSync(file), file).toBe(true);
});

it('watches every module that uses the protocol’s schemas, so a new sender or receiver cannot skip PRODUCT.md', () => {
  const sources = globSync(['src/**/*.{ts,tsx}', 'web/{app,components,lib,mcp,worker}/**/*.{ts,tsx}']);
  expect(sources.length).toBeGreaterThan(50);
  const users = sources.filter((file) => /\bsync(?:Mutation|Application)\b/.test(readFileSync(file, 'utf8')) && file !== 'src/lib/sync-protocol.ts');
  expect(users).toContain('src/lib/sync-client.ts');
  expect(users).toContain('web/app/api/sync/route.ts');
  for (const file of users) expect(SYNC_FILES, file).toContain(file);
});

it('protects the guards themselves: the list names them, CODEOWNERS assigns them to the owner, and the workflow runs every command', () => {
  for (const file of ['scripts/pr-guards.mjs', 'tests/pr-guards.test.ts', '.github/workflows/pr-guards.yml', '.github/pull_request_template.md', '.github/CODEOWNERS']) {
    expect(GUARD_FILES).toContain(file);
  }
  const owners = readFileSync('.github/CODEOWNERS', 'utf8').split('\n').filter((line) => !line.startsWith('#'));
  for (const file of GUARD_FILES) expect(owners.some((line) => line.startsWith(`/${file} `) && line.includes('@slimabbadi')), file).toBe(true);
  const workflow = readFileSync('.github/workflows/pr-guards.yml', 'utf8');
  for (const command of ['sync-boundary', 'migration-backfill', 'guard-changed', 'closing-issues']) {
    expect(workflow, command).toMatch(new RegExp(`pr-guards\\.mjs"? ${command}\\b`));
  }
});

it('fails a PR that changes a guard file without a stated reason, and passes with one', () => {
  for (const file of GUARD_FILES) {
    expect(guardChangeProblem(['README.md', file], ''), file).toContain(GUARD_MESSAGE);
    expect(guardChangeProblem([file], 'Guard change acknowledged: stricter matching for #31')).toBeUndefined();
  }
  expect(guardChangeProblem(['scripts/pr-guards.mjs'], 'Guard change acknowledged: <why>')).toContain('Guard files changed');
  expect(guardChangeProblem(['scripts/pr-guards.mjs'], 'Guard change acknowledged:')).toContain('Guard files changed');
  expect(guardChangeProblem(['scripts/pr-guards.mjs'], '<!-- Guard change acknowledged: because -->')).toContain('Guard files changed');
  expect(guardChangeProblem(['src/lib/store.ts', 'PRODUCT.md', ''], '')).toBeUndefined();
});

const repo = 'slimabbadi/jobfill';
const keywords = ['close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved'];
const closing: [string, string, number[]][] = [
  // The forms in GitHub's "Linking a pull request to an issue" docs, with every keyword.
  ...keywords.flatMap((word): [string, string, number[]][] => [
    [`${word} #5`, `${word} #5`, [5]],
    [`${word} URL`, `${word.toUpperCase()} https://github.com/${repo}/issues/5`, [5]],
    [`${word} owner/repo#N`, `${word.charAt(0).toUpperCase()}${word.slice(1)} ${repo}#5`, [5]],
  ]),
  ['several, each with its keyword', 'Resolves #10, resolves #123, resolves slimabbadi/jobfill#100', [10, 123, 100]],
  // Forms that slipped through the first version.
  ['repo form', 'Closes slimabbadi/jobfill#5', [5]],
  ['URL form', 'Closes https://github.com/slimabbadi/jobfill/issues/5', [5]],
  ['and-list', 'Closes #5 and #6', [5, 6]],
  ['bold keyword', '**Closes** #5', [5]],
  // Conservative over-matching.
  ['colon', 'Closes: #5', [5]],
  ['bold with colon', '**Closes:** #5', [5]],
  ['italic', '_Fixes_ #5', [5]],
  ['comma and and', 'Closes #5, #6 and #7', [5, 6, 7]],
  ['comma and "and"', 'Closes #5, and #6', [5, 6]],
  ['ampersand', 'Closes #5 & #6', [5, 6]],
  ['mixed repos in a list', 'Closes #5, resolves other/repo#9, fixes #7', [5, 7]],
  ['repo case', 'Closes SlimAbbadi/JobFill#5', [5]],
  ['trailing period', 'Closes #5.', [5]],
  ['next line is not a keyword', 'Closes #5\nRefs #6', [5]],
  ['repeated', 'Closes #19 and Fixes #19', [19]],
  ['mid-sentence', 'fixes #4, resolved #5\nCLOSED: #6 and refs #7', [4, 5, 6]],
  // Not closing.
  ['another repo', 'Closes other/repo#9', []],
  ['another repo URL', 'Closes https://github.com/other/repo/issues/9', []],
  ['reference only', 'Refs #5, see #6', []],
  ['placeholder', 'Closes #N when done', []],
  ['other words', 'discloses #3; fixes the #4 bug; prefixes #5', []],
  ['HTML comment', '<!-- Use Closes #19 only when every criterion is done -->\nRefs #19', []],
  ['nested comment', '<<!-- x -->!-- Closes #5 -->', []],
  ['empty', '', []],
];

it.each(closing)('finds what a PR body closes: %s', (_form, body, expected) => {
  expect(closedIssues(body, repo)).toEqual(expected);
});

it('counts a bare #N without a repository, and ignores qualified forms it cannot scope', () => {
  expect(closedIssues('Closes #5, resolves slimabbadi/jobfill#6')).toEqual([5]);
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

it.each([
  ['❌ in the Test column does not unmark a ✅ row', 'Alpha', '| Alpha | ✅ | a.ts | shows ❌ for a failed fill |', false],
  ['"not done" in the Where column does not unmark a ✅ row', 'Alpha', '| Alpha | ✅ | the not done banner | a.test.ts |', false],
  ['"not done" inside the criterion text', 'Alpha not done warning', '| Alpha not done warning | ✅ | a | b |', false],
  ['❌ in the Done column', 'Alpha', '| Alpha | ❌ | a | b |', true],
  ['"not done" in the Done column', 'Alpha', '| Alpha | not done | a | b |', true],
  ['✅ in the Where column only', 'Alpha', '| Alpha | pending | ✅ | b |', true],
  ['✅ in the criterion cell only', 'Alpha', '| ✅ Alpha | | a | b |', true],
  ['✅ on the next row', 'Alpha', '| Alpha | |\n| Beta | ✅ |', true],
  ['a table without edge pipes', 'Alpha', 'Alpha | ✅ | a | b', false],
  ['✅ before the criterion in a list', 'Alpha', '✅ Alpha', false],
  ['a ticked box with ❌ after it', 'Alpha', '- [x] Alpha ❌', true],
])('reads the Done column for table rows: %s', (_name, criterion, body, unmet) => {
  expect(unmetCriteria(`- [ ] ${criterion}`, body)).toEqual(unmet ? [criterion] : []);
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

  const problems = await closingProblems('Closes #19, fixes #20, closes #21, closes #22\n| Only one | ✅ |', read, 'o/r');
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('closes #19');
  expect(problems[0]).toContain('  - Sync retries after a failure');
  expect(problems[0]).toContain('Refs #19');
  expect(problems[0]).toContain('verbatim');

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
const question = 'New column/table derived from existing data?';
const answered = (answer: string) => `Done.\n\n${question}${answer}\n\n## Closing the issue`;
const sql = (statement: string) => schemaMigrations(['web/drizzle/0001_x.sql'], () => statement).length === 1;

it('finds only migrations that add a table or column, ignoring indexes, comments and snapshots', () => {
  expect(schemaMigrations(Object.keys(migrations), read)).toEqual([
    'web/drizzle/0017_new_table.sql', 'web/drizzle/0018_new_column.sql',
  ]);
  expect(schemaMigrations(['web/lib/x.sql', 'web/drizzle/0017_new_table.sql.bak'], () => 'CREATE TABLE a')).toEqual([]);
});

it.each([
  'ALTER TABLE "t" ADD COLUMN "s" text;',
  'ALTER TABLE t ADD "s" text;',
  'alter table t add column if not exists s text;',
  'CREATE TABLE "t" ("id" text);',
  'CREATE UNLOGGED TABLE "t" ("id" text);',
  'CREATE TEMP TABLE t (id text);',
  'CREATE GLOBAL TEMPORARY TABLE t (id text);',
  'create table if not exists t (id text);',
  '-- note\nALTER TABLE t ADD "s" text;',
])('treats this SQL as adding a table or column: %s', (statement) => {
  expect(sql(statement)).toBe(true);
});

it.each([
  'ALTER TABLE "t" ADD CONSTRAINT "fk" FOREIGN KEY ("a") REFERENCES "u"("id");',
  'ALTER TABLE t ADD PRIMARY KEY (id);',
  'ALTER TABLE t ADD UNIQUE (id);',
  "ALTER TYPE kind ADD VALUE 'x';",
  'CREATE INDEX "i" ON "t" ("a");',
  'CREATE UNIQUE INDEX "i" ON "t" ("a");',
  '-- CREATE TABLE later\n-- ADD COLUMN later\nDROP INDEX i;',
])('does not treat this SQL as adding a table or column: %s', (statement) => {
  expect(sql(statement)).toBe(false);
});

const added = ['web/drizzle/0018_new_column.sql'];

it.each([
  ['no body', ''],
  ['no question', 'No answer here'],
  ['the unfilled template', answered(' yes/no — if yes, the migration backfills it and a migration test proves it')],
  ['an empty answer', answered('')],
  ['an answer in a comment', `<!-- ${question} no -->`],
  ['"no idea"', answered(' no idea')],
  ['"nope"', answered(' nope')],
  ['"yes, no backfill written"', answered(' yes, no backfill written')],
  ['a bare "yes"', answered(' yes')],
  ['"yes" with a migration this PR does not add', answered(' yes, backfilled in 0001_other.sql')],
  ['"yes" naming no file', answered(' yes, backfilled')],
  ['an answer in the next section', `${question}\n\n## Closing the issue\nno`],
])('fails a PR that adds a column and gives this answer: %s', (_name, body) => {
  expect(migrationProblem(added, read, body), body).toContain('web/drizzle/0018_new_column.sql');
});

it.each([
  ['no', answered(' no')],
  ['"No."', answered(' No.')],
  ['bold no with a reason', answered(' **No**, it starts empty')],
  ['"No." on the next line', `Done.\n${question}\nNo.\n\n## Closing the issue`],
  ['"No." on the next line after a blank one', `${question}\n\n**no**`],
  ['yes naming the file', answered(' yes, backfilled in 0018_new_column.sql, tested in web/tests/data.test.ts')],
  ['yes naming the path with a dash', answered(' Yes — backfilled in web/drizzle/0018_new_column.sql.')],
  ['lower-case question', 'new column/table derived from existing data? no'],
])('passes a PR that adds a column and gives this answer: %s', (_name, body) => {
  expect(migrationProblem(added, read, body), body).toBeUndefined();
});

it('passes when no migration adds a table or column, whatever the body says', () => {
  expect(migrationProblem(['web/drizzle/0019_index.sql', 'README.md'], read, '')).toBeUndefined();
  expect(migrationProblem([], read, '')).toBeUndefined();
});
