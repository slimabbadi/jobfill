// A rejection handler that does nothing throws the error away: `.catch(() => {})`, `.catch(() => undefined)`,
// `.catch(() => { return; })`, `p['catch'](noop)`, `.then(ok, () => null)`. Handle it, or log it
// (`.catch(console.error)`, `.catch((e) => void console.error(e))`). Where dropping it is right:
//   // eslint-disable-next-line jobfill/no-swallowed-rejection -- <why nothing can be done>
import { memberName, unwrap, variableOf, isFunction } from './util.mjs';

const NOOP_NAMES = /^(noop|ignore|swallow)$/i;

/** `undefined`, `null`, `void 0`: a value that carries nothing. */
function isEmptyValue(node) {
  const value = unwrap(node);
  if (!value) return true;
  if (value.type === 'Identifier') return value.name === 'undefined';
  if (value.type === 'Literal') return value.raw === 'null';
  // `void console.error(e)` does something; `void 0` and `void x` don't.
  return value.type === 'UnaryExpression' && value.operator === 'void' && ['Literal', 'Identifier'].includes(unwrap(value.argument).type);
}

function isNoopFunction(fn) {
  if (fn.body.type !== 'BlockStatement') return isEmptyValue(fn.body);
  return fn.body.body.every((statement) =>
    statement.type === 'EmptyStatement' || (statement.type === 'ReturnStatement' && isEmptyValue(statement.argument)));
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      swallowed: 'This .{{method}} handler discards the rejection. Handle it, log it (.catch(console.error)), or disable the rule with a reason.',
    },
  },
  create(context) {
    const { sourceCode } = context;

    function isNoop(handler, depth = 0) {
      const node = unwrap(handler);
      if (!node || depth > 3) return false;
      if (isFunction(node)) return isNoopFunction(node);
      if (node.type !== 'Identifier') return false;
      const variable = variableOf(sourceCode, node);
      for (const def of variable?.defs ?? []) {
        if (def.type === 'FunctionName' && isNoopFunction(def.node)) return true;
        if (def.type === 'Variable' && def.node.id.type === 'Identifier' && def.node.init) {
          if (isNoop(def.node.init, depth + 1)) return true;
        }
      }
      // An imported `noop` can't be resolved, so go by its name.
      return !variable?.defs.some((def) => def.type !== 'ImportBinding') && NOOP_NAMES.test(node.name);
    }

    return {
      CallExpression(node) {
        const method = memberName(unwrap(node.callee));
        const handler = method === 'catch' ? node.arguments[0] : method === 'then' ? node.arguments[1] : undefined;
        if (handler && isNoop(handler)) context.report({ node: handler, messageId: 'swallowed', data: { method } });
      },
    };
  },
};
