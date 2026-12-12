// A caught error's text can carry SQL, file paths, hostnames or tokens. In a server action or a route
// handler it must be logged, and the client gets a message written for the user. This rule reports a
// caught error (`catch (error)` or `.catch((error) => ...)`) whose `.message`, `.stack`, `.cause`, `String(error)` or
// template form reaches a return value, an object property, JSX, a call argument or a variable that does.
// Logging with `console.*` is allowed. Elsewhere, disable with a reason:
//   // eslint-disable-next-line jobfill/no-raw-error-to-client -- <why the text is safe to show>

const LEAKY_PROPERTIES = new Set(['message', 'stack', 'cause']);
const SERVER_FILE = /\/web\/(lib\/actions[^/]*\.ts|app\/.*\/route\.ts)$/;

const isConsoleCall = (node) =>
  node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.object.type === 'Identifier'
  && node.callee.object.name === 'console';

const hasUseServer = (program) =>
  program.body.some((statement) => statement.type === 'ExpressionStatement' && statement.directive === 'use server');

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      leak: "Don't send a caught error's text to the client: it can carry SQL, paths or tokens. Log it with console.error and return a generic message.",
    },
  },
  create(context) {
    const { sourceCode } = context;
    let applies = SERVER_FILE.test(context.filename.replaceAll('\\', '/'));

    /** Does a value derived from the error reach the client? `message` is text, `raw` is the error itself. */
    function reaches(node, kind, seen) {
      for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
        switch (parent.type) {
          case 'MemberExpression':
            if (parent.object !== child || parent.computed || parent.property.type !== 'Identifier') return false;
            if (!LEAKY_PROPERTIES.has(parent.property.name)) return false;
            kind = 'message';
            continue;
          case 'ConditionalExpression':
            if (parent.test === child) return false;
            continue;
          case 'LogicalExpression':
          case 'TSAsExpression':
          case 'TSNonNullExpression':
          case 'ChainExpression':
          case 'AwaitExpression':
            continue;
          case 'BinaryExpression':
            if (parent.operator === '+') continue;
            return false;
          case 'TemplateLiteral':
            kind = 'message';
            continue;
          case 'ReturnStatement':
          case 'JSXExpressionContainer':
          case 'AssignmentExpression':
            return true;
          case 'Property':
            return parent.value === child;
          case 'ArrowFunctionExpression':
            return parent.body === child;
          case 'CallExpression': {
            if (parent.callee === child) return false;
            if (isConsoleCall(parent)) return false;
            if (parent.callee.type === 'Identifier' && parent.callee.name === 'String') {
              kind = 'message';
              continue;
            }
            return kind === 'message';
          }
          case 'VariableDeclarator': {
            if (parent.init !== child || parent.id.type !== 'Identifier') return false;
            const [variable] = sourceCode.getDeclaredVariables(parent);
            if (!variable || seen.has(variable)) return false;
            seen.add(variable);
            return variable.references.some((ref) => ref.identifier !== parent.id && reaches(ref.identifier, kind, seen));
          }
          default:
            return false;
        }
      }
      return false;
    }

    function inspect(variable) {
      for (const { identifier } of variable.references) {
        if (!reaches(identifier, 'raw', new Set())) continue;
        context.report({ node: identifier, messageId: 'leak' });
      }
    }

    const caughtParameter = (fn) => {
      const [first] = fn.params;
      if (first?.type !== 'Identifier') return undefined;
      return sourceCode.getDeclaredVariables(fn).find((variable) => variable.name === first.name);
    };

    return {
      Program(program) {
        applies ||= hasUseServer(program);
      },
      CatchClause(node) {
        if (!applies || node.param?.type !== 'Identifier') return;
        const variable = sourceCode.getDeclaredVariables(node).find((entry) => entry.name === node.param.name);
        if (variable) inspect(variable);
      },
      CallExpression(node) {
        if (!applies || node.callee.type !== 'MemberExpression') return;
        // `.catch(handler)` and the rejection handler of `.then(onFulfilled, handler)`.
        const handler = node.callee.property.name === 'catch' ? node.arguments[0]
          : node.callee.property.name === 'then' ? node.arguments[1] : undefined;
        if (handler?.type !== 'ArrowFunctionExpression' && handler?.type !== 'FunctionExpression') return;
        const variable = caughtParameter(handler);
        if (variable) inspect(variable);
      },
    };
  },
};
