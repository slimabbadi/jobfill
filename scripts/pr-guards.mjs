// Pull-request guards that need no judgement call, run by .github/workflows/pr-guards.yml.
//   git diff --name-only BASE...HEAD | node scripts/pr-guards.mjs sync-boundary
//   git diff --name-only --diff-filter=A BASE...HEAD -- web/drizzle | PR_BODY=... node scripts/pr-guards.mjs migration-backfill
//   git diff --name-only BASE...HEAD | PR_BODY=... node scripts/pr-guards.mjs guard-changed
//   PR_BODY=... GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=... node scripts/pr-guards.mjs closing-issues
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Files that decide what syncs between the extension and the server: the protocol, the pinned contract, the module
 * that strips and sends, and the server endpoint and its row mapping. tests/pr-guards.test.ts fails when a module
 * that uses the protocol's schemas is missing here.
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

/** The message to fail with when a sync file changed and PRODUCT.md did not, else undefined. */
export function syncBoundaryProblem(changedFiles) {
  const changed = new Set(changedFiles.map((file) => file.trim()).filter(Boolean));
  const touched = SYNC_FILES.filter((file) => changed.has(file));
  if (!touched.length || changed.has('PRODUCT.md')) return undefined;
  return `${SYNC_MESSAGE}\nChanged without PRODUCT.md: ${touched.join(', ')}`;
}

export const GUARD_MESSAGE =
  'This changes the PR guards themselves. Add a line "Guard change acknowledged: <why>" to the PR description; the owner reviews it (.github/CODEOWNERS).';

/** Fails when a guard file changed and the PR body has no "Guard change acknowledged: <reason>" line. */
export function guardChangeProblem(changedFiles, prBody) {
  const changed = new Set(changedFiles.map((file) => file.trim()).filter(Boolean));
  const touched = GUARD_FILES.filter((file) => changed.has(file));
  if (!touched.length) return undefined;
  const reason = /^[ \t]*guard change acknowledged:[ \t]*(\S.*)$/im.exec(withoutComments(prBody ?? ''))?.[1];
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

/** Fenced blocks (an unclosed one runs to the end, as on GitHub) and inline code spans: quoted keywords close nothing. */
const withoutCode = (text) => text
  .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n(?:[\s\S]*?^[ \t]*\1[`~]*[ \t]*$|[\s\S]*)/gm, '')
  .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '');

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

const tableCells = (line) => line.split('|').slice(line.startsWith('|') ? 1 : 0).map((cell) => cell.trim());
const marked = (text) => /✅|\[x\]/.test(text) && !/❌|not done/.test(text);

/**
 * Criteria the PR body does not mark done. A table row counts when the cell after the one naming the criterion (the
 * Done column) holds ✅ or [x] and no ❌ or "not done"; any other line when it names the criterion and carries ✅ or [x]
 * outside the criterion's own text. The criterion text must match the issue's, case and markup aside.
 */
export function unmetCriteria(issueBody, prBody) {
  const lines = withoutComments(prBody ?? '').split('\n');
  return openCriteria(issueBody).filter((criterion) => {
    const wanted = squash(criterion);
    return !lines.some((raw) => {
      if (!squash(raw).includes(wanted)) return false;
      if (!raw.trim().startsWith('|')) return marked(squash(raw).replace(wanted, ''));
      const cells = tableCells(raw.trim());
      const at = cells.findIndex((cell) => squash(cell).includes(wanted));
      return cells[at + 1] !== undefined && marked(cells[at + 1]);
    });
  });
}

const MIGRATION = /^web\/drizzle\/[^/]+\.sql$/;
// ADD of a constraint, key or enum value adds no column; any other ADD (with or without COLUMN) does.
const ADDS_COLUMN = /\bADD\s+(?!(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|EXCLUDE|VALUE)\b)/i;
const CREATES_TABLE = /\bCREATE\s+(?:\w+\s+){0,2}TABLE\b/i;

/** Migrations that add a table or column. Comments are not statements. */
export function schemaMigrations(addedFiles, read) {
  return addedFiles.map((file) => file.trim()).filter((file) => MIGRATION.test(file)).filter((file) => {
    const sql = read(file).replace(/--[^\n]*/g, '');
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
  if (answersBackfill(derivedAnswer(withoutComments(prBody ?? '')) ?? '', files)) return undefined;
  return [
    `This PR adds a table or column in ${migrations.join(', ')}. Answer "New column/table derived from existing data?" in the PR body with "no", or "yes, backfilled in <migration file this PR adds>".`,
    'A table or column derived from existing rows needs a backfill in the migration, or every existing row looks new after deploy.',
  ].join('\n');
}

async function issueBody(api, repository, token, number) {
  const response = await fetch(`${api}/repos/${repository}/issues/${number}`, {
    headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Could not read issue #${number}: HTTP ${response.status}`);
  const issue = await response.json();
  // A number can name a pull request; its body holds no acceptance criteria.
  return issue.pull_request ? undefined : issue.body ?? '';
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
      `The PR closes #${number} but does not mark these acceptance criteria done. Copy each criterion's text verbatim from the issue into its own table row (✅ in the Done column) or line (✅ or [x]):`,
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

async function main(command) {
  if (command === 'sync-boundary') {
    const problem = syncBoundaryProblem((await readStdin()).split('\n'));
    if (problem) console.error(`::error title=Sync boundary::${problem.split('\n')[0]}\n${problem}`);
    else console.log('No sync-boundary change, or PRODUCT.md changed with it.');
    return problem ? 1 : 0;
  }
  if (command === 'guard-changed') {
    const problem = guardChangeProblem((await readStdin()).split('\n'), process.env.PR_BODY ?? '');
    if (problem) console.error(`::error title=Guard changed::${problem.split('\n')[0]}\n${problem}`);
    else console.log('No guard file changed, or the PR acknowledges the change.');
    return problem ? 1 : 0;
  }
  if (command === 'migration-backfill') {
    const problem = migrationProblem((await readStdin()).split('\n'), (file) => readFileSync(file, 'utf8'), process.env.PR_BODY ?? '');
    if (problem) console.error(`::error title=Migration backfill::${problem.split('\n')[0]}\n${problem}`);
    else console.log('No new table or column in a migration, or the PR answers the backfill question.');
    return problem ? 1 : 0;
  }
  if (command === 'closing-issues') {
    const { PR_BODY, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_API_URL = 'https://api.github.com' } = process.env;
    if (!GITHUB_REPOSITORY) throw new Error('GITHUB_REPOSITORY is not set.');
    const problems = await closingProblems(PR_BODY ?? '', (number) =>
      issueBody(GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, number), GITHUB_REPOSITORY);
    for (const problem of problems) console.error(`::error title=Closing keyword::${problem.split('\n')[0]}\n${problem}`);
    if (!problems.length) console.log(`Closed issues: ${closedIssues(PR_BODY, GITHUB_REPOSITORY).map((number) => `#${number}`).join(', ') || 'none'}. No unmet criteria.`);
    return problems.length ? 1 : 0;
  }
  console.error('Usage: pr-guards.mjs sync-boundary | closing-issues | migration-backfill | guard-changed');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
