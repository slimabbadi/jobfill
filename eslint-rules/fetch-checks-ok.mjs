// `fetch` resolves for a 404 or a 500 too. Reading the body of such a response, or dropping it, treats a failed
// request as a success. This rule reports a `fetch(...)` whose response is never checked: the call is discarded
// (alone, awaited, `void`ed or only `.catch`-ed), or its response variable (`const res = await fetch(...)`, or the
// parameter of `.then((res) => ...)`) is never read for `.ok` or `.status` inside its function. A response that is
// returned or handed to another function is left to that code. Elsewhere, disable with a reason:
//   // eslint-disable-next-line jobfill/fetch-checks-ok -- <why any status is fine here>

const CHECKED = new Set(['ok', 'status']);
const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

const isFetch = (node) =>
  node.type === 'CallExpression'
  && ((node.callee.type === 'Identifier' && node.callee.name === 'fetch')
    || (node.callee.type === 'MemberExpression' && !node.callee.computed && node.callee.property.name === 'fetch'
      && node.callee.object.type === 'Identifier' && ['window', 'globalThis', 'self'].includes(node.callee.object.name)));

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      unchecked: 'This fetch response is never checked for `.ok` or `.status`, so a 4xx or 5xx reply is treated as success.',
    },
  },
  create(context) {
    const { sourceCode } = context;

    /** True when some reference to the response variable reads .ok/.status, or hands the response on. */
    function handled(variable) {
      return variable.references.some(({ identifier }) => {
        const parent = identifier.parent;
        if (parent.type === 'VariableDeclarator' && parent.id === identifier) return false;
        if (parent.type === 'MemberExpression' && parent.object === identifier) {
          return !parent.computed && CHECKED.has(parent.property.name);
        }
        // `res` returned, passed to a function, or destructured: the response is someone else's to check.
        return parent.type !== 'ExpressionStatement';
      });
    }

    function variableOf(declarator) {
      if (declarator.id.type !== 'Identifier') return 'other';
      return sourceCode.getDeclaredVariables(declarator).find((variable) => variable.name === declarator.id.name);
    }

    return {
      CallExpression(node) {
        if (!isFetch(node)) return;
        let current = node;
        for (;;) {
          const parent = current.parent;
          if (parent.type === 'AwaitExpression' || parent.type === 'ChainExpression') { current = parent; continue; }
          if (parent.type === 'UnaryExpression' && parent.operator === 'void') { current = parent; continue; }
          if (parent.type === 'MemberExpression' && parent.object === current && parent.parent.type === 'CallExpression'
            && parent.parent.callee === parent) {
            const method = parent.property.name;
            const call = parent.parent;
            if (method === 'catch' || method === 'finally') { current = call; continue; }
            if (method === 'then') {
              const [onFulfilled] = call.arguments;
              if (!onFulfilled || !FUNCTIONS.has(onFulfilled.type)) return;
              const [param] = onFulfilled.params;
              const variable = param?.type === 'Identifier'
                ? sourceCode.getDeclaredVariables(onFulfilled).find((entry) => entry.name === param.name) : undefined;
              if (!param || (variable && !handled(variable))) context.report({ node, messageId: 'unchecked' });
              return;
            }
            return;
          }
          break;
        }
        const parent = current.parent;
        if (parent.type === 'ExpressionStatement') {
          context.report({ node, messageId: 'unchecked' });
        } else if (parent.type === 'VariableDeclarator' && parent.init === current) {
          const variable = variableOf(parent);
          if (variable && variable !== 'other' && !handled(variable)) context.report({ node, messageId: 'unchecked' });
        }
      },
    };
  },
};
