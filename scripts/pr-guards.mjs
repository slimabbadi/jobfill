// Pull-request guards that need no judgement call, run by .github/workflows/pr-guards.yml.
//   git diff --name-only BASE...HEAD | node scripts/pr-guards.mjs sync-boundary
//   git diff --name-only --diff-filter=A BASE...HEAD -- web/drizzle | PR_BODY=... node scripts/pr-guards.mjs migration-backfill
//   PR_BODY=... GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=... node scripts/pr-guards.mjs closing-issues
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Files that decide what syncs between the extension and the server. Keep in step with src/lib/sync-contract.ts. */
export const SYNC_FILES = [
  'src/lib/sync-protocol.ts',
  'src/lib/sync-contract.ts',
  'web/app/api/sync/route.ts',
  'web/lib/sync-jobs.ts',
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

/** Issue numbers a PR body closes. Comments and code are ignored, so the template's instructions and quoted keywords never count. */
export function closedIssues(body) {
  const numbers = new Set();
  for (const match of withoutCode(withoutComments(body ?? '')).matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi)) {
    numbers.add(Number(match[1]));
  }
  return [...numbers];
}

/** Unticked `- [ ]` lines in an issue body: its acceptance criteria. */
export function openCriteria(issueBody) {
  return [...withoutComments(issueBody ?? '').matchAll(/^[ \t]*[-*][ \t]+\[ \][ \t]+(.+?)[ \t]*$/gm)].map((match) => match[1]);
}

const squash = (text) => text.toLowerCase().replace(/[`*_~|>\\]/g, '').replace(/\s+/g, ' ').trim();

/** Criteria the PR body does not mark done: a line naming the criterion that carries ✅ or [x], and neither ❌ nor "not done". */
export function unmetCriteria(issueBody, prBody) {
  const lines = withoutComments(prBody ?? '').split('\n').map(squash);
  return openCriteria(issueBody).filter((criterion) => {
    const wanted = squash(criterion);
    return !lines.some((line) =>
      line.includes(wanted) && /✅|\[x\]/.test(line) && !/❌|not done/.test(line));
  });
}

const DERIVED_LINE = /derived from existing data\?[ \t]*[*_]*[ \t]*(yes|no)\b(?![ \t]*\/[ \t]*(?:yes|no)\b)([^\n]*)/i;

/** Migrations that add a table or column. Comments are not statements. */
export function schemaMigrations(addedFiles, read) {
  return addedFiles.map((file) => file.trim()).filter((file) => /^web\/drizzle\/[^/]+\.sql$/.test(file))
    .filter((file) => /\b(?:CREATE\s+TABLE|ADD\s+COLUMN)\b/i.test(read(file).replace(/--[^\n]*/g, '')));
}

/**
 * The message to fail with when a PR adds a table or column in a migration and its body does not answer the
 * "derived from existing data?" line: "no", or "yes" with the backfill named. The template's unfilled yes/no does not count.
 */
export function migrationProblem(addedFiles, read, prBody) {
  const migrations = schemaMigrations(addedFiles, read);
  if (!migrations.length) return undefined;
  const answer = DERIVED_LINE.exec(withoutComments(prBody ?? ''));
  if (answer && (answer[1].toLowerCase() === 'no' || /backfill/i.test(answer[2]))) return undefined;
  const why = answer
    ? 'You answered yes without naming the backfill: say which migration backfills it and which test proves it.'
    : 'Answer "New column/table derived from existing data? yes/no" in the PR body (yes, with the backfill and its test; or no).';
  return [
    `This PR adds a table or column in ${migrations.join(', ')}. ${why}`,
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
export async function closingProblems(prBody, read) {
  const problems = [];
  for (const number of closedIssues(prBody)) {
    const body = await read(number);
    if (body === undefined) continue;
    const unmet = unmetCriteria(body, prBody);
    if (!unmet.length) continue;
    problems.push([
      `The PR closes #${number} but does not mark these acceptance criteria done (✅ or [x] on the line naming the criterion):`,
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
      issueBody(GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, number));
    for (const problem of problems) console.error(`::error title=Closing keyword::${problem.split('\n')[0]}\n${problem}`);
    if (!problems.length) console.log(`Closed issues: ${closedIssues(PR_BODY).map((number) => `#${number}`).join(', ') || 'none'}. No unmet criteria.`);
    return problems.length ? 1 : 0;
  }
  console.error('Usage: pr-guards.mjs sync-boundary | closing-issues | migration-backfill');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
