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
  // Exactly the two bare calls and the bare `void`: that pins `ignoreVoid: false`, while the handled calls below stay
  // allowed, `void task().catch(report)` among them.
  const reported = result.messages.map((message) => [message.ruleId, message.source ?? '']);
  expect(result.messages.map((message) => message.ruleId), JSON.stringify(reported)).toEqual(Array(3).fill('@typescript-eslint/no-floating-promises'));
}, 120_000);
