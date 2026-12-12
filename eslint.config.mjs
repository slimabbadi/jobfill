// A bug-catching linter, not a formatter. It exists for the failure class that review kept finding in
// agent-written PRs: promise errors that vanish, and a few project rules that agents keep breaking.
// Type-aware rules need the TypeScript project of each workspace (root extension, web/, inbound/), which
// projectService discovers per file. The local rules live in eslint-rules/ and have RuleTester fixtures
// in tests/lint/. tests/lint-probes.test.mjs proves the typed rules still fire in every workspace.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import jobfill from './eslint-rules/index.mjs';

// Without the generated WXT, Next and wrangler types the typed rules degrade silently: a floating `fetch()` in
// inbound/ is `any` and passes. `pnpm lint` generates them first; running eslint directly fails loudly.
const GENERATED_TYPES = ['.wxt/wxt.d.ts', 'web/next-env.d.ts', 'inbound/.wrangler/runtime.d.ts'];
const missing = GENERATED_TYPES.filter((file) => !existsSync(fileURLToPath(new URL(file, import.meta.url))));
if (missing.length) {
  throw new Error(`Type-aware lint needs generated types that are missing: ${missing.join(', ')}. Run \`pnpm lint\`, or \`pnpm lint:types\` first.`);
}

const TS = '**/*.{ts,tsx,mts}';
const WEB = 'web/**/*.{ts,tsx}';
const APP = ['web/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'];

export const lintConfig = tseslint.config(
  { ignores: ['**/node_modules/', '**/.output/', '**/.wxt/', '**/.next/', '**/.wrangler/', '**/dist/', 'web/drizzle/', 'e2e/output/'] },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  // Plain .mjs (the lint rules, their tests, build scripts) has no TypeScript project, so it only gets this.
  { files: ['**/*.mjs'], rules: { 'no-unused-vars': 'error' } },
  {
    files: [TS],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { '@typescript-eslint': tseslint.plugin, jobfill },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: false }],
      // `void promise` is not handling it: end the chain with `.catch(handler)`, or use launch() from src/lib/tasks.ts.
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }],
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: true, checksConditionals: true }],
      '@typescript-eslint/await-thenable': 'error',
      'jobfill/no-swallowed-rejection': 'error',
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
    // Browser storage throws when it is blocked or full. Everything goes through src/lib/safe-storage.ts.
    files: APP,
    ignores: ['src/lib/safe-storage.ts'],
    rules: { 'jobfill/no-direct-storage': 'error' },
  },
  {
    // `${day}T12:00:00Z` is UTC noon, not the owner's noon. Stored moments come from `dayMoment` (web/lib/dates.ts);
    // UTC day arithmetic and formatting from src/lib/calendar-day.ts.
    files: [WEB],
    ignores: ['web/lib/dates.ts'],
    rules: { 'jobfill/no-day-timestamp-string': 'error' },
  },
  {
    // Deleted jobs stay as tombstones so sync can't resurrect them. Purges belong in web/lib/purge-jobs.ts, which does
    // not exist yet: add it, with its reason, when a real purge is needed. Tests reset fixtures with a commented disable.
    files: [WEB],
    ignores: ['web/lib/purge-jobs.ts'],
    rules: { 'jobfill/no-job-hard-delete': 'error' },
  },
  {
    // Server actions and route handlers (web/lib/actions*.ts, web/app/**/route.ts, any 'use server' module or function):
    // log a caught error, never return its text to the client.
    files: [WEB],
    rules: { 'jobfill/no-raw-error-to-client': 'error' },
  },
  {
    files: ['web/components/**/*.{ts,tsx}', 'src/entrypoints/**/*.{ts,tsx}'],
    rules: { 'jobfill/fetch-checks-ok': 'error' },
  },
);

// The probes are deliberately bad files; tests/lint-probes.test.mjs lints them with lintConfig directly.
export default [...lintConfig, { ignores: ['**/tests/lint-probe.ts'] }];
