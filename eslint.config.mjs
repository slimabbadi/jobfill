// A bug-catching linter, not a formatter. It exists for the failure class that review kept finding in
// agent-written PRs: promise errors that vanish. Type-aware rules need the TypeScript project of
// each workspace (root extension, web/, inbound/), which projectService discovers per file.
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import fetchChecksOk from './eslint-rules/fetch-checks-ok.mjs';
import noRawErrorToClient from './eslint-rules/no-raw-error-to-client.mjs';

// `.catch(() => undefined)` and friends throw the error away. Handle it, log it
// (`.catch(console.error)`), or add `// eslint-disable-next-line no-restricted-syntax -- <why it is safe>`.
const HANDLER = '/^(ArrowFunctionExpression|FunctionExpression)$/';
const DISCARDS = [
  ['an empty function body', (arg) => `[${arg}.body.type='BlockStatement'][${arg}.body.body.length=0]`],
  ['undefined', (arg) => `[${arg}.body.type='Identifier'][${arg}.body.name='undefined']`],
  ['null', (arg) => `[${arg}.body.type='Literal'][${arg}.body.raw='null']`],
  ['void', (arg) => `[${arg}.body.type='UnaryExpression'][${arg}.body.operator='void']`],
];
// `.catch(handler)` and the rejection handler of `.then(onFulfilled, handler)`.
const CALLS = [
  ['catch', 'arguments.0', ''],
  ['then', 'arguments.1', '[arguments.length=2]'],
];
const swallowedCatch = CALLS.flatMap(([method, arg, extra]) =>
  DISCARDS.map(([what, body]) => ({
    selector: `CallExpression[callee.property.name='${method}']${extra}[${arg}.type=${HANDLER}]${body(arg)}`,
    message: `This .${method} handler discards the rejection (${what}). Handle it, log it, or disable the rule with a reason.`,
  })),
);

// Day timestamps. `${day}T12:00:00Z` is UTC noon, which is not the owner's noon, and it can sit in the future
// today. Stored moments come from `dayMoment`; day arithmetic and UTC formatting from `calendarDay`.
// Both live in web/lib/dates.ts, the only file allowed to build the string.
const dayTimestamp = [
  { selector: 'TemplateElement[value.raw=/^T\\d{2}:\\d{2}/]' },
  { selector: 'Literal[value=/^T\\d{2}:\\d{2}/]' },
].map((rule) => ({
  ...rule,
  message: "Don't build a day timestamp from a string. Use dayMoment(day) for a stored moment, or calendarDay(day) for UTC day arithmetic and formatting (web/lib/dates.ts).",
}));

// A deleted job stays in the table with `deleted_at` set, so a device that syncs later can't bring it back
// (see the comment on `jobs.deletedAt`). Hard deletes belong in one reviewed module, web/lib/purge-jobs.ts
// (it does not exist yet; add it, with its reason, when a real purge is needed). Tests reset fixtures with a
// commented disable.
const JOBS_TABLE = '(delete\\s+from|truncate(\\s+table)?)\\s+"?jobs\\b';
const jobHardDelete = [
  "CallExpression[callee.property.name='delete'][arguments.0.type='Identifier'][arguments.0.name='jobs']",
  "CallExpression[callee.property.name='delete'][arguments.0.type='MemberExpression'][arguments.0.property.name='jobs']",
  `TemplateElement[value.raw=/${JOBS_TABLE}/i]`,
].map((selector) => ({
  selector,
  message: 'Never hard-delete jobs: set deletedAt so sync can\'t resurrect the job. Purges belong in web/lib/purge-jobs.ts.',
}));
const webSyntax = ['error', ...swallowedCatch, ...dayTimestamp, ...jobHardDelete];

export default tseslint.config(
  { ignores: ['**/node_modules/', '**/.output/', '**/.wxt/', '**/.next/', '**/.wrangler/', '**/dist/', 'web/drizzle/', 'e2e/output/'] },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['**/*.{ts,tsx,mts}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      jobfill: { rules: { 'no-raw-error-to-client': noRawErrorToClient, 'fetch-checks-ok': fetchChecksOk } },
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: false }],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: true, checksConditionals: true }],
      '@typescript-eslint/await-thenable': 'error',
      'no-restricted-syntax': ['error', ...swallowedCatch],
    },
  },
  {
    // Only React code. The rule treats any `use*` call as a hook, which would flag Playwright's `use`
    // fixture callback and the extension's non-React `useFlow`.
    files: [
      '**/*.tsx',
      'src/ui/**/*.ts',
      'src/entrypoints/dashboard/use*.ts',
      'web/components/**/*.ts',
      'web/lib/use-*.ts',
    ],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['web/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': webSyntax },
  },
  {
    files: ['web/lib/dates.ts'],
    rules: { 'no-restricted-syntax': ['error', ...swallowedCatch, ...jobHardDelete] },
  },
  {
    files: ['web/lib/purge-jobs.ts'],
    rules: { 'no-restricted-syntax': ['error', ...swallowedCatch, ...dayTimestamp] },
  },
  {
    // Server actions and route handlers: web/lib/actions*.ts, web/app/**/route.ts and any 'use server' module.
    files: ['web/**/*.{ts,tsx}'],
    rules: { 'jobfill/no-raw-error-to-client': 'error' },
  },
  {
    // Browser storage throws when it is blocked or full. Everything goes through src/lib/safe-storage.ts.
    files: ['web/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
    ignores: ['src/lib/safe-storage.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...['localStorage', 'sessionStorage'].map((name) => ({
          name,
          message: `Use readStorage and writeStorage from safe-storage instead of ${name}: direct access throws when storage is blocked or full.`,
        })),
      ],
      'no-restricted-properties': [
        'error',
        ...['window', 'globalThis', 'self'].flatMap((object) => ['localStorage', 'sessionStorage'].map((property) => ({
          object,
          property,
          message: 'Use readStorage and writeStorage from safe-storage: direct access throws when storage is blocked or full.',
        }))),
      ],
    },
  },
  {
    files: ['web/components/**/*.{ts,tsx}', 'src/entrypoints/**/*.{ts,tsx}'],
    rules: { 'jobfill/fetch-checks-ok': 'error' },
  },
);
