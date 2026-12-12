import babelParser from '@babel/eslint-parser';

/**
 * Only the form filler is linted, and only for one rule: checkable inputs must be restored through
 * click(), never by assigning `.checked`, or React's own state keeps the filled value.
 */
export default [
  {
    files: ['src/lib/fill.ts'],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: { plugins: ['@babel/plugin-syntax-typescript'] },
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "AssignmentExpression > MemberExpression.left[property.name='checked']",
          message: 'Restore checkables with click() so React and other controlled forms see the change.',
        },
      ],
    },
  },
];
