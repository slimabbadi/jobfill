// `fetch` resolves for a 404 or a 500 too, so reading the body of an unchecked response treats a failed request as a
// success. The rule requires a branch on `ok` or `status`, or a call to a response-check helper, before the first
// body read (`json()`, `text()`, `blob()`, `arrayBuffer()`, `formData()`, `bytes()`, `.body`). Logging the status is
// not a check, and a check after the read is too late. It follows the response through aliases (`const r = res`),
// bracket access (`res['ok']`), destructuring (`const { ok } = res`), `.then((res) => ...)` and inline
// `(await fetch(url)).json()`. A response that is only returned or handed to another function is left to that
// code. A fetch whose response is discarded is reported. Elsewhere, disable with a reason:
//   // eslint-disable-next-line jobfill/fetch-checks-ok -- <why any status is fine here>
import { memberName, unwrap, variableOf } from './util.mjs';

const BODY_READS = new Set(['json', 'text', 'blob', 'arrayBuffer', 'formData', 'bytes', 'body']);
const CHECKED = new Set(['ok', 'status']);
const CHECK_HELPER = /^(assertOk|ensureOk|requireOk|expectOk|checkResponse|assertResponse|ensureResponseOk|raiseForStatus|throwIfNotOk)$/;
const COMPARISONS = new Set(['==', '===', '!=', '!==', '<', '<=', '>', '>=']);

const isFetchCall = (node) => {
  const callee = unwrap(node.callee);
  if (callee.type === 'Identifier') return callee.name === 'fetch';
  return callee.type === 'MemberExpression' && memberName(callee) === 'fetch'
    && callee.object.type === 'Identifier' && ['window', 'globalThis', 'self'].includes(callee.object.name);
};

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      unchecked: 'This fetch response is never checked for `.ok` or `.status`, so a 4xx or 5xx reply is treated as success.',
      late: 'This fetch response body is read before `.ok` or `.status` is checked. Branch on the status first, or call a response-check helper.',
    },
  },
  create(context) {
    const { sourceCode } = context;

    /** Is this `.ok`/`.status` read used to decide something, rather than logged or formatted? */
    function isBranch(node, depth = 0) {
      let child = node;
      for (let parent = child.parent; parent; child = parent, parent = parent.parent) {
        switch (parent.type) {
          case 'UnaryExpression':
            if (parent.operator !== '!') return false;
            continue;
          case 'BinaryExpression':
            if (!COMPARISONS.has(parent.operator)) return false;
            continue;
          case 'TSNonNullExpression':
          case 'ChainExpression':
            continue;
          case 'LogicalExpression':
            // `res.ok || fail();` guards. `log(res.status ?? 0)` only passes the value along.
            if (parent.operator !== '??' && parent.left === child && parent.parent.type === 'ExpressionStatement') return true;
            continue;
          case 'IfStatement':
          case 'WhileStatement':
          case 'DoWhileStatement':
            return parent.test === child;
          case 'ForStatement':
            return parent.test === child;
          case 'ConditionalExpression':
            return parent.test === child;
          case 'ReturnStatement':
            return true;
          case 'ArrowFunctionExpression':
            return parent.body === child;
          case 'VariableDeclarator': {
            // const ok = res.ok; if (!ok) ...
            if (depth > 1 || parent.id.type !== 'Identifier') return false;
            const [variable] = sourceCode.getDeclaredVariables(parent);
            return !!variable && variable.references.some((ref) => ref.identifier !== parent.id && isBranch(ref.identifier, depth + 1));
          }
          default:
            return false;
        }
      }
      return false;
    }

    /** Looks through every alias of a response. Returns where the first body read and the first check are. */
    function analyse(variable) {
      let firstRead = Infinity;
      let firstCheck = Infinity;
      let handedOn = false;
      const seen = new Set();
      const queue = [variable];
      while (queue.length) {
        const current = queue.shift();
        if (seen.has(current)) continue;
        seen.add(current);
        for (const reference of current.references) {
          if (reference.isWrite() && !reference.isRead()) continue;
          const { identifier } = reference;
          const parent = identifier.parent;
          const at = identifier.range[0];
          if (parent.type === 'MemberExpression' && parent.object === identifier) {
            const name = memberName(parent);
            if (name && BODY_READS.has(name)) firstRead = Math.min(firstRead, at);
            else if (name && CHECKED.has(name) && isBranch(parent)) firstCheck = Math.min(firstCheck, at);
          } else if (parent.type === 'VariableDeclarator' && parent.init === identifier) {
            if (parent.id.type === 'Identifier') queue.push(...sourceCode.getDeclaredVariables(parent));
            else if (parent.id.type === 'ObjectPattern') {
              for (const property of parent.id.properties) {
                const key = property.type === 'Property' && !property.computed && property.key.type === 'Identifier' ? property.key.name : undefined;
                if (key && BODY_READS.has(key)) firstRead = Math.min(firstRead, at);
                // A destructured `ok` or `status` is a check when something branches on it.
                else if (key && CHECKED.has(key) && property.value.type === 'Identifier') {
                  const flag = sourceCode.getDeclaredVariables(parent).find((entry) => entry.name === property.value.name);
                  if (flag?.references.some((ref) => !ref.init && isBranch(ref.identifier))) firstCheck = Math.min(firstCheck, at);
                }
              }
            }
          } else if (parent.type === 'CallExpression' && parent.arguments.includes(identifier)) {
            const callee = unwrap(parent.callee);
            const name = callee.type === 'Identifier' ? callee.name : memberName(callee);
            if (name && CHECK_HELPER.test(name)) firstCheck = Math.min(firstCheck, at);
            else handedOn = true;
          } else if (parent.type !== 'ExpressionStatement') {
            handedOn = true;
          }
        }
      }
      return { firstRead, firstCheck, handedOn };
    }

    function judge(node, variable) {
      const { firstRead, firstCheck, handedOn } = analyse(variable);
      if (firstRead < Infinity) {
        if (firstCheck > firstRead) context.report({ node, messageId: 'late' });
      } else if (firstCheck === Infinity && !handedOn) {
        context.report({ node, messageId: 'unchecked' });
      }
    }

    return {
      CallExpression(node) {
        if (!isFetchCall(node)) return;
        let current = node;
        let awaited = false;
        for (;;) {
          const parent = current.parent;
          if (parent.type === 'AwaitExpression') { awaited = true; current = parent; continue; }
          if (parent.type === 'ChainExpression' || (parent.type === 'UnaryExpression' && parent.operator === 'void')
            || parent.type === 'TSNonNullExpression' || parent.type === 'TSAsExpression') { current = parent; continue; }
          if (parent.type === 'MemberExpression' && parent.object === current && parent.parent.type === 'CallExpression'
            && parent.parent.callee === parent && !awaited) {
            const method = memberName(parent);
            const call = parent.parent;
            if (method === 'catch' || method === 'finally') { current = call; continue; }
            if (method === 'then') {
              const [callback] = call.arguments;
              if (!callback || !['ArrowFunctionExpression', 'FunctionExpression'].includes(callback.type)) return;
              const [param] = callback.params;
              if (!param) return context.report({ node, messageId: 'unchecked' });
              if (param.type !== 'Identifier') return;
              const variable = sourceCode.getDeclaredVariables(callback).find((entry) => entry.name === param.name);
              if (variable) judge(node, variable);
            }
            return;
          }
          break;
        }
        const parent = current.parent;
        if (parent.type === 'ExpressionStatement') return context.report({ node, messageId: 'unchecked' });
        if (!awaited) return;
        if (parent.type === 'MemberExpression' && parent.object === current) {
          // (await fetch(url)).json()
          const name = memberName(parent);
          if (name && BODY_READS.has(name)) context.report({ node, messageId: 'late' });
          return;
        }
        if (parent.type === 'VariableDeclarator' && parent.init === current && parent.id.type === 'Identifier') {
          const [variable] = sourceCode.getDeclaredVariables(parent);
          if (variable) judge(node, variable);
        } else if (parent.type === 'AssignmentExpression' && parent.right === current && parent.left.type === 'Identifier') {
          const variable = variableOf(sourceCode, parent.left);
          if (variable) judge(node, variable);
        }
      },
    };
  },
};
