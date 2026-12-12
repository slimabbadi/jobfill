// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, test } from 'vitest';
import { lintConfig } from '../eslint.config.mjs';

// The typed rules only work while TypeScript resolves real types. typescript-eslint runs on TypeScript 6 while tsc
// runs 7, and inbound/ needs generated wrangler types. If a resolution change turned a promise into `any`, the
// rule would stay silent and nothing else would notice. Each workspace's probe must still be reported.
const root = fileURLToPath(new URL('..', import.meta.url));
const probes = [
  { workspace: 'extension', file: 'tests/lint-probe.ts' },
  { workspace: 'web', file: 'web/tests/lint-probe.ts' },
  { workspace: 'inbound', file: 'inbound/tests/lint-probe.ts' },
];

test.each(probes)('the typed floating-promise rule still reports in $workspace', async ({ file }) => {
  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: lintConfig });
  const [result] = await eslint.lintFiles([file]);
  const fatal = result.messages.filter((message) => message.fatal);
  expect(fatal, JSON.stringify(fatal)).toEqual([]);
  const floating = result.messages.filter((message) => message.ruleId === '@typescript-eslint/no-floating-promises');
  expect(floating, JSON.stringify(result.messages)).toHaveLength(2);
}, 120_000);
