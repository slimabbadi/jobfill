// Pull-request guards that need no judgement call, run by .github/workflows/pr-guards.yml. They read a PR's text
// with heuristics and no check is required to merge: they catch honest mistakes, not someone working around them.
//   git diff --name-only BASE...HEAD | node scripts/pr-guards.mjs sync-boundary <base PRODUCT.md> <head PRODUCT.md>
//   git diff --name-status BASE...HEAD -- web/drizzle | PR_BODY=... node scripts/pr-guards.mjs migration-backfill
//   git diff --name-only BASE...HEAD | PR_BODY=... node scripts/pr-guards.mjs guard-changed
//   PR_BODY=... GITHUB_REPOSITORY=owner/repo ISSUES_JSON='{"5":"issue body","6":null}' node scripts/pr-guards.mjs closing-issues
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Files that decide what syncs between the extension and the server: the protocol, the pinned contract, the module
 * that strips and sends, and the server endpoint and its row mapping. tests/pr-guards.test.ts fails when a module
 * that imports a value from the protocol module is missing here.
 */
export const SYNC_FILES = [
  'src/lib/sync-protocol.ts',
  'src/lib/sync-contract.ts',
  'src/lib/sync-client.ts',
  'web/app/api/sync/route.ts',
  'web/lib/sync-jobs.ts',
];

/** The guards themselves. A PR runs its own copy of these, so changing one needs a stated reason and the owner's review. */
export const GUARD_FILES = [
  'scripts/pr-guards.mjs',
  'scripts/pr-guards.d.mts',
  'tests/pr-guards.test.ts',
  '.github/workflows/pr-guards.yml',
  '.github/pull_request_template.md',
  '.github/CODEOWNERS',
];

export const SYNC_MESSAGE =
  'This changes what syncs between the extension and server; update PRODUCT.md\'s sync section in the same PR.';

const changedSet = (files) => new Set(files.map((file) => file.trim()).filter(Boolean));

/** PRODUCT.md's "## What syncs" section without comments and with whitespace collapsed, so reflowing is no change. */
export function syncSection(product) {
  const lines = withoutComments(product ?? '').split('\n');
  const start = lines.findIndex((line) => /^##[ \t]+What syncs[ \t]*$/.test(line));
  if (start < 0) return '';
  const end = lines.findIndex((line, index) => index > start && /^##?[ \t]/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join(' ').replace(/\s+/g, ' ').trim();
}

/** The message to fail with when a sync file changed and PRODUCT.md's sync section did not, else undefined. */
export function syncBoundaryProblem(changedFiles, baseProduct, headProduct) {
  const changed = changedSet(changedFiles);
  const touched = SYNC_FILES.filter((file) => changed.has(file));
  if (!touched.length) return undefined;
  const section = syncSection(headProduct);
  if (section && section !== syncSection(baseProduct)) return undefined;
  return `${SYNC_MESSAGE}\nThe "## What syncs" section did not change, but these did: ${touched.join(', ')}`;
}

export const GUARD_MESSAGE =
  'This changes the PR guards themselves. Add a line "Guard change acknowledged: <why>" to the PR description; the owner reviews it (.github/CODEOWNERS).';

/** Fails when a guard file changed and the PR body has no "Guard change acknowledged: <reason>" line. */
export function guardChangeProblem(changedFiles, prBody) {
  const changed = changedSet(changedFiles);
  const touched = GUARD_FILES.filter((file) => changed.has(file));
  if (!touched.length) return undefined;
  const reason = /^[ \t]*guard change acknowledged:[ \t]*(\S.*)$/im.exec(withoutBlocks(withoutComments(prBody ?? '')))?.[1];
  if (reason && !/^<.*>$/.test(reason.trim())) return undefined;
  return `${GUARD_MESSAGE}\nGuard files changed: ${touched.join(', ')}`;
}

/** Repeats until stable, so a comment hidden inside another one's removal leaves nothing behind. */
function withoutComments(text) {
  for (let previous = ''; previous !== text;) {
    previous = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  }
  return text;
}

/** Fenced blocks; an unclosed one runs to the end, as on GitHub. */
const withoutFences = (text) =>
  text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?^[ \t]*\1[`~]*[ \t]*$|[\s\S]*)/gm, '');

/** Indented code blocks: four spaces or a tab after a blank line, outside a list, where the indent continues an item. */
function withoutIndentedCode(text) {
  let inList = false;
  let inCode = false;
  let afterBlank = true;
  return text.split('\n').filter((line) => {
    if (!line.trim()) {
      afterBlank = true;
      return true;
    }
    const indented = /^(?: {4}|\t)/.test(line);
    inCode = indented && !inList && (inCode || afterBlank);
    afterBlank = false;
    if (/^ {0,3}(?:[-*+]|\d+[.)])[ \t]/.test(line)) inList = true;
    else if (!/^[ \t]/.test(line)) inList = false;
    return !inCode;
  }).join('\n');
}

const withoutBlocks = (text) => withoutIndentedCode(withoutFences(text));

/** Code blocks and inline code spans: quoted keywords close nothing. */
const withoutCode = (text) => withoutBlocks(text).replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '');

const KEYWORD = /(?<![A-Za-z0-9])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?![A-Za-z0-9])[*_~]*[ \t]*:?[ \t]*[*_~]*[ \t]*/gi;
const REFERENCE = /^(?:https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)\b|([\w.-]+\/[\w.-]+)#(\d+)\b|#(\d+)\b)/i;
const SEPARATOR = /^[ \t]*(?:,|;|&|\band\b)[ \t]*(?:\band\b[ \t]*)?/i;

/**
 * Issue numbers of `repository` (owner/repo) that a PR body closes: GitHub's keyword forms (#N, owner/repo#N and the
 * issue URL), with emphasis around the keyword, and every reference in a comma-, "and"- or "&"-separated list after it.
 * GitHub only links the first, so this over-matches on purpose. Comments and code are ignored, so the template's
 * instructions and quoted keywords never count.
 */
export function closedIssues(body, repository = '') {
  const text = withoutCode(withoutComments(body ?? ''));
  const numbers = new Set();
  for (const keyword of text.matchAll(KEYWORD)) {
    let rest = text.slice(keyword.index + keyword[0].length);
    for (let reference = REFERENCE.exec(rest); reference; reference = REFERENCE.exec(rest)) {
      const [whole, urlRepo, urlNumber, shortRepo, shortNumber, bareNumber] = reference;
      const named = urlRepo ?? shortRepo;
      if (!named || named.toLowerCase() === repository.toLowerCase()) numbers.add(Number(urlNumber ?? shortNumber ?? bareNumber));
      rest = rest.slice(whole.length);
      const separator = SEPARATOR.exec(rest);
      if (!separator) break;
      rest = rest.slice(separator[0].length);
    }
  }
  return [...numbers];
}

/** Unticked `- [ ]` lines in an issue body: its acceptance criteria. */
export function openCriteria(issueBody) {
  return [...withoutComments(issueBody ?? '').matchAll(/^[ \t]*[-*][ \t]+\[ \][ \t]+(.+?)[ \t]*$/gm)].map((match) => match[1]);
}

const squash = (text) => text.toLowerCase().replace(/[`*_~|>\\]/g, '').replace(/\s+/g, ' ').trim();

const CELL_BREAK = /(?<!\\)\|/;
const marked = (text) => /✅|\[x\]/.test(text) && !/❌|not done/.test(text);

/** Whether this line of the PR body marks the criterion (already squashed) done. */
function marksDone(raw, criterion) {
  const line = raw.trim();
  // A table row, with or without outer pipes: a whole cell is the criterion, and the next one is its Done cell.
  if (CELL_BREAK.test(line.replace(/(`+)[\s\S]*?\1/g, ''))) {
    const cells = line.replace(/^\|/, '').split(CELL_BREAK).map(squash);
    const at = cells.indexOf(criterion);
    return at >= 0 && marked(cells[at + 1] ?? '');
  }
  // Otherwise the line is the criterion alone, with ✅ or [x] before or after it.
  const item = squash(line.replace(/^(?:[-*+]|\d+[.)])[ \t]+/, ''));
  const bare = item.replace(/^(?:(?:✅|\[x\])[ \t]*)+|(?:[ \t]*(?:✅|\[x\]))+$/g, '');
  return bare !== item && bare === criterion;
}

/** Criteria the PR body does not mark done. The text must be the issue's, case and markup aside. */
export function unmetCriteria(issueBody, prBody) {
  const lines = withoutBlocks(withoutComments(prBody ?? '')).split('\n');
  return openCriteria(issueBody).filter((criterion) => !lines.some((line) => marksDone(line, squash(criterion))));
}

const MIGRATION = /^web\/drizzle\/[^/]+\.sql$/;
// ADD of a constraint, key or enum value adds no column; any other ADD (with or without COLUMN) does.
// The whitespace sits inside the lookahead so that backtracking can't skip past a line break to get around it.
const ADDS_COLUMN = /\bADD\b(?!\s+(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|EXCLUDE|VALUE)\b)/i;
const CREATES_TABLE = /\bCREATE\s+(?:\w+\s+){0,2}TABLE\b/i;

/** SQL with comments, string literals and quoted names blanked, so their words are not read as statements. */
const statements = (sql) =>
  sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, ' _ ');

/** Migrations that add a table or column. */
export function schemaMigrations(addedFiles, read) {
  return addedFiles.map((file) => file.trim()).filter((file) => MIGRATION.test(file)).filter((file) => {
    const sql = statements(read(file));
    return CREATES_TABLE.test(sql) || ADDS_COLUMN.test(sql);
  });
}

/** What follows the question: on its line, or on the next filled line when the line ends there. Emphasis is dropped. */
function derivedAnswer(body) {
  const question = /derived from existing data\?/i.exec(body);
  if (!question) return undefined;
  const lines = body.slice(question.index + question[0].length).split('\n').map((line) => line.replace(/[*`]+|(?<![\w])_+|_+(?![\w])/g, '').trim());
  return lines.find(Boolean) ?? '';
}

/** Only "no", or "yes, backfilled in <a migration this PR adds>", answers the question. */
function answersBackfill(answer, addedFiles) {
  if (/^no(?:[.!]?$|[ \t]*[,;:—–-][ \t]*\S)/i.test(answer)) return true;
  const file = /^yes[ \t]*[,;:—–-][ \t]*backfilled in[ \t]+(\S+?)(?:[,;.]?(?:\s|$))/i.exec(answer)?.[1];
  return !!file && addedFiles.some((added) => MIGRATION.test(added) && (added === file || added.endsWith(`/${file}`)));
}

/**
 * The message to fail with when a PR adds a table or column in a migration and its body does not answer the
 * "derived from existing data?" line with "no" or "yes, backfilled in <one of the PR's migrations>". The template's
 * unfilled "yes/no", "no idea" and "yes, no backfill written" do not count.
 */
export function migrationProblem(addedFiles, read, prBody) {
  const files = addedFiles.map((file) => file.trim()).filter(Boolean);
  const migrations = schemaMigrations(files, read);
  if (!migrations.length) return undefined;
  if (answersBackfill(derivedAnswer(withoutBlocks(withoutComments(prBody ?? ''))) ?? '', files)) return undefined;
  return [
    `This PR adds a table or column in ${migrations.join(', ')}. Answer "New column/table derived from existing data?" in the PR body with "no", or "yes, backfilled in <migration file this PR adds>".`,
    'A table or column derived from existing rows needs a backfill in the migration, or every existing row looks new after deploy.',
  ].join('\n');
}

/** Fails for a migration the base already has that was edited, removed or renamed: databases have run it. */
export function editedMigrationProblem(changes) {
  const edited = changes.filter(([status, file]) => status !== 'A' && MIGRATION.test(file)).map(([, file]) => file);
  if (!edited.length) return undefined;
  return `Migrations already on the base branch are immutable, add a new one instead: ${edited.join(', ')}`;
}

/** Problems for every closed issue that still has a criterion the PR does not mark done. */
export async function closingProblems(prBody, read, repository = '') {
  const problems = [];
  for (const number of closedIssues(prBody, repository)) {
    const body = await read(number);
    if (body === undefined) continue;
    const unmet = unmetCriteria(body, prBody);
    if (!unmet.length) continue;
    problems.push([
      `The PR closes #${number} but does not mark these acceptance criteria done. Copy each criterion's text verbatim from the issue into a table cell of its own, with ✅ in the Done cell after it, or onto a line of its own with ✅ or [x]:`,
      ...unmet.map((criterion) => `  - ${criterion}`),
      `Mark each done with where and which test, or use "Refs #${number}" instead of "Closes #${number}".`,
    ].join('\n'));
  }
  return problems;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function report(title, ...problems) {
  const found = problems.filter(Boolean);
  for (const problem of found) console.error(`::error title=${title}::${problem.split('\n')[0]}\n${problem}`);
  return found.length ? 1 : 0;
}

async function main(command, args) {
  const { PR_BODY = '', GITHUB_REPOSITORY, ISSUES_JSON } = process.env;
  if (command === 'sync-boundary') {
    const [base, head] = args.map((file) => readFileSync(file, 'utf8'));
    if (head === undefined) throw new Error('Usage: pr-guards.mjs sync-boundary <base PRODUCT.md> <head PRODUCT.md>');
    const failed = report('Sync boundary', syncBoundaryProblem((await readStdin()).split('\n'), base, head));
    if (!failed) console.log('No sync-boundary change, or the sync section of PRODUCT.md changed with it.');
    return failed;
  }
  if (command === 'guard-changed') {
    const failed = report('Guard changed', guardChangeProblem((await readStdin()).split('\n'), PR_BODY));
    if (!failed) console.log('No guard file changed, or the PR acknowledges the change.');
    return failed;
  }
  if (command === 'migration-backfill') {
    const changes = (await readStdin()).split('\n').filter(Boolean).map((line) => line.split('\t'));
    const added = changes.filter(([status]) => status === 'A').map(([, file]) => file);
    const failed = report('Migration backfill', editedMigrationProblem(changes),
      migrationProblem(added, (file) => readFileSync(file, 'utf8'), PR_BODY));
    if (!failed) console.log('No edited migration, and no new table or column without a backfill answer.');
    return failed;
  }
  if (command === 'closing-issues') {
    if (!GITHUB_REPOSITORY || !ISSUES_JSON) throw new Error('GITHUB_REPOSITORY and ISSUES_JSON must be set.');
    const issues = JSON.parse(ISSUES_JSON);
    const problems = await closingProblems(PR_BODY, async (number) => {
      // Fail closed: an issue the workflow did not fetch can't be checked.
      if (!Object.hasOwn(issues, number)) throw new Error(`The text of issue #${number} was not fetched.`);
      return issues[number] ?? undefined;
    }, GITHUB_REPOSITORY);
    const failed = report('Closing keyword', ...problems);
    if (!failed) console.log(`Closed issues: ${closedIssues(PR_BODY, GITHUB_REPOSITORY).map((number) => `#${number}`).join(', ') || 'none'}. No unmet criteria.`);
    return failed;
  }
  console.error('Usage: pr-guards.mjs sync-boundary | closing-issues | migration-backfill | guard-changed');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2], process.argv.slice(3)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
