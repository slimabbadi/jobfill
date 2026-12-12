// Reading `localStorage` or `sessionStorage` throws in some privacy modes and sandboxed frames, and writing throws
// when the quota is full. Everything goes through src/lib/safe-storage.ts (readStorage, writeStorage). The rule
// reports the bare globals and any property access or destructuring of those names, so `window.localStorage`,
// `const w = globalThis; w.localStorage`, `document.defaultView?.sessionStorage`, `self['localStorage']` and
// `const { localStorage } = window` are all caught. Elsewhere, disable with a reason:
//   // eslint-disable-next-line jobfill/no-direct-storage -- <why the throw is handled here>
import { keyName, memberName } from './util.mjs';

const AREAS = new Set(['localStorage', 'sessionStorage']);

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      direct: 'Use readStorage and writeStorage from safe-storage instead of {{name}}: direct access throws when storage is blocked or full.',
    },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program(program) {
        const globalScope = sourceCode.getScope(program);
        const seen = new Set();
        const report = (identifier) => {
          if (seen.has(identifier)) return;
          seen.add(identifier);
          context.report({ node: identifier, messageId: 'direct', data: { name: identifier.name } });
        };
        for (const name of AREAS) {
          // With the DOM lib the name is an implicit global variable; without it the reference is unresolved.
          const variable = globalScope.set.get(name);
          if (variable && variable.defs.length === 0) variable.references.forEach((ref) => report(ref.identifier));
        }
        for (const ref of globalScope.through) if (AREAS.has(ref.identifier.name)) report(ref.identifier);
      },
      MemberExpression(node) {
        const name = memberName(node);
        if (name && AREAS.has(name)) context.report({ node, messageId: 'direct', data: { name } });
      },
      Property(node) {
        if (node.parent.type !== 'ObjectPattern') return;
        const name = keyName(node);
        if (name && AREAS.has(name)) context.report({ node, messageId: 'direct', data: { name } });
      },
    };
  },
};
