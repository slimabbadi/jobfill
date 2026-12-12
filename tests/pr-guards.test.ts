import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import {
  closedIssues, closingProblems, editedMigrationProblem, GUARD_FILES, GUARD_MESSAGE, guardChangeProblem,
  migrationProblem, openCriteria, schemaMigrations, SYNC_FILES, SYNC_MESSAGE, syncBoundaryProblem, syncSection,
  unmetCriteria,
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

const product = (sync: string, other = 'Plain copy.') =>
  `# Product\n\n## What syncs\n\n${sync}\n\n## Brand Commitments\n\n${other}\n`;
const before = product('- Sync carries company and title.');

it('fails when a sync file changes and the sync section does not, naming the files, and passes when it does', () => {
  const after = product('- Sync carries company, title and salary.');
  for (const file of SYNC_FILES) {
    expect(syncBoundaryProblem(['README.md', file], before, before)).toContain(SYNC_MESSAGE);
    expect(syncBoundaryProblem([file, 'PRODUCT.md'], before, after)).toBeUndefined();
  }
  expect(syncBoundaryProblem(['src/lib/sync-protocol.ts'], before, before)).toContain('src/lib/sync-protocol.ts');
  expect(syncBoundaryProblem(['src/lib/store.ts', 'README.md', ''], before, before)).toBeUndefined();
  expect(syncBoundaryProblem([], before, before)).toBeUndefined();
});

it.each([
  ['another section changed', product('- Sync carries company and title.', 'New copy.')],
  ['the section was only reflowed', product('- Sync carries\n  company and title.')],
  ['only a comment was added to it', product('- Sync carries company and title. <!-- touched -->')],
  ['the section was removed', '# Product\n\n## Brand Commitments\n\nPlain copy.\n'],
  ['the section was renamed', before.replace('## What syncs', '## Sync')],
])('does not accept a PRODUCT.md change where %s', (_name, after) => {
  expect(syncBoundaryProblem(['src/lib/sync-client.ts', 'PRODUCT.md'], before, after)).toContain('src/lib/sync-client.ts');
});

it('reads the sync section of the real PRODUCT.md, subheadings included, and accepts adding the section', () => {
  expect(syncSection(readFileSync('PRODUCT.md', 'utf8'))).toContain('status history');
  expect(syncSection(readFileSync('PRODUCT.md', 'utf8'))).not.toContain('Name: Jobfill');
  expect(syncSection(product('One.\n\n### Deletes\n\nTwo.'))).toBe('One. ### Deletes Two.');
  expect(syncBoundaryProblem(['src/lib/sync-client.ts'], '# Product\n', before)).toBeUndefined();
});

it('watches files that exist, so a rename cannot silently disarm the guard', () => {
  for (const file of [...SYNC_FILES, ...GUARD_FILES]) expect(existsSync(file), file).toBe(true);
});

/** Imports and re-exports that bring a value out of the protocol module; `import type` can't send or accept anything. */
const usesProtocol = (source: string) =>
  /^(?:import|export)\s+(?!type\b)[^;]*?from\s+['"][^'"]*\/sync-protocol['"]|\bimport\(\s*['"][^'"]*\/sync-protocol['"]/m.test(source);

it.each([
  "import { syncPull } from './sync-protocol';",
  "import {\n  syncChange,\n} from '@shared/sync-protocol';",
  "import * as protocol from '../lib/sync-protocol';",
  "export { syncCursor } from './sync-protocol';",
  "export * from './sync-protocol';",
  "const protocol = await import('./sync-protocol');",
])('counts this as using the protocol: %s', (source) => {
  expect(usesProtocol(source)).toBe(true);
});

it('does not count a type-only import of the protocol', () => {
  expect(usesProtocol("import type { SyncMutation } from './sync-protocol';\nimport { x } from './y';")).toBe(false);
});

it('watches every module that imports from the protocol, so a new sender or receiver cannot skip PRODUCT.md', () => {
  const sources = globSync(['src/**/*.{ts,tsx}', 'web/{app,components,lib,mcp,worker}/**/*.{ts,tsx}']);
  expect(sources.length).toBeGreaterThan(50);
  const users = sources.filter((file) => usesProtocol(readFileSync(file, 'utf8')));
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
  // Indented code blocks are code, but an indented list item is not.
  ['indented code block', 'Example:\n\n    Closes #5\n\nDone.', []],
  ['indented block over a blank line', '\n    Closes #5\n\n    Fixes #6', []],
  ['tab-indented block', 'Example:\n\n\tCloses #5', []],
  ['nested list item', '- work\n\n    Closes #5', [5]],
  ['indented continuation of a paragraph', 'This\n    Closes #5', [5]],
  ['text after an indented block', '\n    code\nCloses #5', [5]],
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
  ['a longer criterion in a cell', 'Retry in web', '| Retry in web on 502 | ✅ | a | b |', true],
  ['a longer criterion on a list line', 'Retry in web', '- [x] Retry in web on 502', true],
  ['the criterion inside a sentence', 'Retry in web', '✅ Retry in web is not there yet', true],
  ['the criterion in a cell with other words', 'Retry in web', '| Done: Retry in web | ✅ |', true],
  ['✅ in the Test column without outer pipes', 'Alpha', 'Alpha | | a | ✅', true],
  ['❌ in the Test column without outer pipes', 'Alpha', 'Alpha | ✅ | a | ❌ case', false],
  ['a mark after the criterion', 'Alpha', '- Alpha ✅', false],
  ['a numbered ticked item', 'Alpha', '1. [x] Alpha', false],
  ['a pipe inside code on a list line', 'Handle `a|b`', '- [x] Handle `a|b`', false],
  ['an escaped pipe in a cell', 'Handle `a|b`', '| Handle `a\\|b` | ✅ |', false],
  ['a fenced table', 'Alpha', '```\n| Alpha | ✅ |\n```', true],
  ['an indented table', 'Alpha', 'Example:\n\n    | Alpha | ✅ |', true],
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
  "ALTER TABLE t ADD \"s\" text DEFAULT '--';",
  "UPDATE t SET a = 'it''s -- fine'; ALTER TABLE t ADD s text;",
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
  '/* ADD COLUMN later */ DROP INDEX i;',
  'ALTER TABLE t ADD\n  CONSTRAINT "fk" CHECK (a > 0);',
  'ALTER TABLE t ADD  CONSTRAINT "u" UNIQUE (a);',
  'ALTER TABLE t ADD\n\tPRIMARY KEY (id);',
  "ALTER TABLE \"t\" ALTER COLUMN \"title\" SET DEFAULT 'Add a title';",
  "INSERT INTO t (a) VALUES ('CREATE TABLE x; ADD y');",
  'ALTER TABLE t RENAME COLUMN a TO "add more";',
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
  ['an answer in a fence', `\`\`\`\n${question} no\n\`\`\``],
  ['an answer fenced under the question', `${question}\n\`\`\`\nno\n\`\`\``],
  ['an answer in an indented block', `Example:\n\n    ${question} no`],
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

it('fails a PR that edits, removes or renames a migration the base has, and allows new ones', () => {
  for (const status of ['M', 'D', 'T']) {
    expect(editedMigrationProblem([[status, 'web/drizzle/0001_init.sql']]), status).toContain('0001_init.sql');
  }
  expect(editedMigrationProblem([['A', 'web/drizzle/0017_new.sql'], ['M', 'web/drizzle/meta/_journal.json']])).toBeUndefined();
});

// The workflow's own commands, run as Actions runs `shell: bash`, so a broken pipe or SHA can't turn into a pass.
const workflow = readFileSync('.github/workflows/pr-guards.yml', 'utf8');

/** The `run` script of each named step. */
function runSteps(yaml: string) {
  const steps = new Map<string, string>();
  const lines = yaml.split('\n');
  let name = '';
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    name = /^ {6}- name: (.+)$/.exec(line)?.[1] ?? name;
    const run = /^ {8}run: (.+)$/.exec(line)?.[1];
    if (!run) continue;
    const block: string[] = [];
    while (run === '|' && /^(?: {10}|\s*$)/.test(lines[index + 1] ?? 'end')) block.push((lines[++index] ?? '').slice(10));
    steps.set(name, run === '|' ? block.join('\n') : run);
  }
  return steps;
}

const steps = runSteps(workflow);
const step = (name: string) => {
  const found = [...steps].find(([title]) => title.includes(name));
  if (!found) throw new Error(`No step named ${name}`);
  return found[1];
};
const scratch = mkdtempSync(join(tmpdir(), 'pr-guards-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const bash = (script: string, cwd: string, env: Record<string, string>) =>
  spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', RUNNER_TEMP: scratch, ...env },
  });

/** A repository holding the guard script, whose HEAD applies `changes` (a path mapped to null is removed) to a base. */
function repository(changes: Record<string, string | null>) {
  const dir = mkdtempSync(join(scratch, 'repo-'));
  const git = (...args: string[]) => execFileSync('git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8' }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git('init', '-q');
  cpSync('scripts/pr-guards.mjs', join(dir, 'scripts/pr-guards.mjs'));
  write('PRODUCT.md', before);
  write('src/lib/sync-client.ts', 'export const sent = 1;\n');
  write('web/drizzle/0001_init.sql', 'CREATE TABLE "a" ("id" text);\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) rmSync(join(dir, path));
    else write(path, text);
  }
  git('add', '-A');
  git('commit', '-qm', 'head', '--allow-empty');
  return { dir, env: { BASE_SHA: base, HEAD_SHA: git('rev-parse', 'HEAD'), PR_BODY: '' } };
}

const repoSteps = ['sync boundary', 'migration', 'guards change'];

it('runs the guard steps with pipefail', () => {
  expect(workflow).toMatch(/^defaults:\n {2}run:\n {4}shell: bash$/m);
});

it.each(repoSteps)('passes the %s step on an empty change and fails it when a commit is unavailable', (name) => {
  const { dir, env } = repository({});
  expect(bash(step(name), dir, env).status).toBe(0);
  const missing = '0123456789012345678901234567890123456789';
  expect(bash(step(name), dir, { ...env, BASE_SHA: missing }).status).not.toBe(0);
  if (name !== 'guards change') expect(bash(step(name), dir, { ...env, HEAD_SHA: missing }).status).not.toBe(0);
});

it.each<[string, string, Record<string, string | null>, number]>([
  ['a sync change alone', 'sync boundary', { 'src/lib/sync-client.ts': 'export const sent = 2;\n' }, 1],
  ['a sync change with its section', 'sync boundary',
    { 'src/lib/sync-client.ts': 'export const sent = 2;\n', 'PRODUCT.md': product('- Sync carries more.') }, 0],
  ['a renamed sync file', 'sync boundary', { 'src/lib/sync-client.ts': null, 'src/lib/sender.ts': 'export const sent = 1;\n' }, 1],
  ['an edited migration', 'migration', { 'web/drizzle/0001_init.sql': 'CREATE TABLE "a" ("id" uuid);\n' }, 1],
  ['a removed migration', 'migration', { 'web/drizzle/0001_init.sql': null }, 1],
  ['a new index migration', 'migration', { 'web/drizzle/0002_index.sql': 'CREATE INDEX "i" ON "a" ("id");\n' }, 0],
  ['a new table with no answer', 'migration', { 'web/drizzle/0002_table.sql': 'CREATE TABLE "b" ("id" text);\n' }, 1],
  ['a removed guard script', 'guards change', { 'scripts/pr-guards.mjs': null }, 1],
  ['a renamed guard script', 'guards change', { 'scripts/pr-guards.mjs': null, 'scripts/other.mjs': '// moved\n' }, 1],
])('checks %s against a real repository', (_name, name, changes, status) => {
  const { dir, env } = repository(changes);
  const result = bash(step(name), dir, env);
  expect(result.status, result.stderr).toBe(status);
});

/**
 * `gh api repos/o/r/issues/N` for a few issues, so the fetch step runs without a network. In Node, not sh: `echo`
 * treats backslashes differently in dash (CI) and bash (many dev machines).
 */
const fakeGh = `#!/usr/bin/env node
const issues = {
  19: { body: '## Criteria\\n- [ ] Alpha' },
  20: { body: 'No boxes' },
  31: { pull_request: {}, body: '- [ ] Beta' },
};
const number = process.argv[3].replace('repos/o/r/issues/', '');
if (issues[number]) console.log(JSON.stringify(issues[number]));
else {
  console.error(number === '404' ? 'gh: Not Found (HTTP 404)' : 'gh: Server Error (HTTP 500)');
  process.exitCode = 1;
}
`;

function fetchIssues(body: string) {
  const dir = mkdtempSync(join(scratch, 'gh-'));
  writeFileSync(join(dir, 'gh'), fakeGh);
  chmodSync(join(dir, 'gh'), 0o755);
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const result = bash(step('Fetch the text'), dir,
    { PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: output, PR_BODY: body });
  return { status: result.status, stderr: result.stderr, issues: readFileSync(output, 'utf8').replace(/^issues=/, '').trim() };
}

it('fetches every referenced issue as data, which the check then reads without a token', () => {
  const body = 'Closes #19 and https://github.com/o/r/issues/20, see #31, #404 and #19.';
  const fetched = fetchIssues(body);
  expect(fetched.status, fetched.stderr).toBe(0);
  expect(JSON.parse(fetched.issues)).toEqual({ 19: '## Criteria\n- [ ] Alpha', 20: '', 31: null, 404: null });

  const check = (prBody: string, issues: string) => spawnSync('node', ['scripts/pr-guards.mjs', 'closing-issues'], {
    encoding: 'utf8', env: { PATH: process.env.PATH ?? '', GITHUB_REPOSITORY: 'o/r', PR_BODY: prBody, ISSUES_JSON: issues },
  });
  expect(check(body, fetched.issues).status).toBe(1);
  expect(check(`${body}\n| Alpha | ✅ |`, fetched.issues).status).toBe(0);
  // An issue that was not fetched can't be checked, so the check fails.
  expect(check('Closes #7', fetched.issues).status).toBe(1);
  expect(check('Closes #19', '').status).toBe(1);

  expect(fetchIssues('No references here').status).toBe(0);
  expect(fetchIssues('Closes #500').status).not.toBe(0);
});

it('keeps the issue token in the one job that runs no code from the PR', () => {
  const jobs = new Map(workflow.split(/^ {2}(?=[\w-]+:$)/m).map((job) => [job.slice(0, job.indexOf(':')), job]));
  const fetcher = jobs.get('issue-text') ?? '';
  expect(fetcher).toContain('issues: read');
  expect(fetcher).not.toMatch(/actions\/checkout|scripts\//);
  for (const name of ['repo-guards', 'closing-issues']) {
    expect(jobs.get(name), name).toContain('scripts/');
    expect(jobs.get(name), name).not.toMatch(/github\.token|GITHUB_TOKEN|GH_TOKEN|issues: |write/);
  }
});
