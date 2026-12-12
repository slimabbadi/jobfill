import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { afterAll, describe, it } from 'vitest';

// RuleTester drives vitest: every fixture is its own test case.
RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.describeSkip = describe.skip;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.itSkip = it.skip;

/** Fixtures only need syntax and scope analysis, so no TypeScript project is loaded. */
export const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' },
});

/** `count` reports of one messageId. */
export const errors = (messageId, count = 1) => Array.from({ length: count }, () => ({ messageId }));
