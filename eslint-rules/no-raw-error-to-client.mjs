// A caught error's text can carry SQL, file paths, hostnames or tokens. In a server action or a route handler it is
// logged, and the client gets a message written for the user. The rule applies to web/lib/actions*.ts, web/app/**/route.ts,
// any module with a 'use server' directive, and any function with its own 'use server' directive (inline actions in a
// page module). It follows a caught error (`catch (e)`, `catch ({ message })`, `.catch((e) => ...)`,
// `.then(ok, (e) => ...)`) and the text taken from it (`e.message`, `e['message']`, `const { message } = e`,
// `String(e)`, `${e}`, `e.stack`, `e.cause`) through variables, objects, arrays, concatenation and
// JSON.stringify to where it leaves the server: a returned value (the server action's result), JSX, or a response
// sink (`new Response(x)`, `Response.json(x)`, `NextResponse.*(x)`, `json(x)`, `redirect(x)`, `res.send(x)`).
// Calls that log are fine: `console.*`, `logger.*`, or any function that is not a response sink.
//   // eslint-disable-next-line jobfill/no-raw-error-to-client -- <why the text is safe to show>
import { keyName, memberName, unwrap, variableOf } from './util.mjs';

const LEAKY = new Set(['message', 'stack', 'cause']);
const SERVER_FILE = /(^|\/)web\/(lib\/actions[^/]*\.ts|app\/.*\/route\.ts)$/;
const SINK_FUNCTIONS = /^(json|jsonResponse|respond|reply|send|fail|redirect|permanentRedirect|notFound)$/;
const SINK_OBJECTS = new Set(['Response', 'NextResponse']);
const SINK_METHODS = new Set(['json', 'send', 'end', 'write', 'redirect', 'sendStatus']);
const PASS_THROUGH = new Set(['stringify']); // JSON.stringify

const hasUseServer = (body) => body.some((statement) => statement.type === 'ExpressionStatement' && statement.directive === 'use server');
const functionBody = (fn) => (fn.body.type === 'BlockStatement' ? fn.body.body : []);

function isSink(call) {
  const callee = unwrap(call.callee);
  if (call.type === 'NewExpression') return callee.type === 'Identifier' && SINK_OBJECTS.has(callee.name);
  if (callee.type === 'Identifier') return SINK_FUNCTIONS.test(callee.name);
  if (callee.type !== 'MemberExpression') return false;
  if (callee.object.type === 'Identifier' && SINK_OBJECTS.has(callee.object.name)) return true;
  return SINK_METHODS.has(memberName(callee) ?? '');
}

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
    let fileApplies = SERVER_FILE.test(context.filename.replaceAll('\\', '/'));

    const inServerFunction = (node) => {
      for (let current = node.parent; current; current = current.parent) {
        if (current.type === 'Program') return false;
        if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(current.type) && hasUseServer(functionBody(current))) return true;
      }
      return false;
    };
    const applies = (node) => fileApplies || inServerFunction(node);

    /** Does a value derived from the error leave the server? `message` is text, `raw` is the error itself. */
    function leaves(node, kind, seen) {
      for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
        switch (parent.type) {
          case 'MemberExpression': {
            if (parent.object !== child) return false;
            const name = memberName(parent);
            if (!name || !LEAKY.has(name)) return false;
            kind = 'message';
            continue;
          }
          case 'ConditionalExpression':
            if (parent.test === child) return false;
            continue;
          case 'LogicalExpression':
          case 'TSAsExpression':
          case 'TSNonNullExpression':
          case 'TSSatisfiesExpression':
          case 'ChainExpression':
          case 'AwaitExpression':
          case 'ArrayExpression':
          case 'SpreadElement':
          case 'ObjectExpression':
            continue;
          case 'Property':
            if (parent.value !== child) return false;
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
          case 'ArrowFunctionExpression':
            return parent.body === child;
          case 'NewExpression':
          case 'CallExpression': {
            if (parent.callee === child) return false;
            const callee = unwrap(parent.callee);
            if (callee.type === 'Identifier' && callee.name === 'String' && parent.type === 'CallExpression') {
              kind = 'message';
              continue;
            }
            if (callee.type === 'MemberExpression' && PASS_THROUGH.has(memberName(callee) ?? '')) continue;
            return isSink(parent);
          }
          case 'VariableDeclarator': {
            if (parent.init !== child) return false;
            if (parent.id.type === 'ObjectPattern' && kind === 'raw') {
              // const { message } = error
              return parent.id.properties.some((property) => {
                const name = keyName(property);
                const target = property.type === 'Property' && property.value.type === 'AssignmentPattern' ? property.value.left : property.value;
                if (!name || !LEAKY.has(name) || target?.type !== 'Identifier') return false;
                const variable = sourceCode.getDeclaredVariables(parent).find((entry) => entry.name === target.name);
                return !!variable && followVariable(variable, 'message', seen);
              });
            }
            if (parent.id.type !== 'Identifier') return false;
            const [variable] = sourceCode.getDeclaredVariables(parent);
            return !!variable && followVariable(variable, kind, seen);
          }
          default:
            return false;
        }
      }
      return false;
    }

    function followVariable(variable, kind, seen) {
      if (seen.has(variable)) return false;
      seen.add(variable);
      return variable.references.some((ref) => !(ref.isWrite() && !ref.isRead()) && leaves(ref.identifier, kind, seen));
    }

    function inspect(variable, kind) {
      for (const ref of variable.references) {
        if (ref.isWrite() && !ref.isRead()) continue;
        if (leaves(ref.identifier, kind, new Set([variable]))) context.report({ node: ref.identifier, messageId: 'leak' });
      }
    }

    function inspectBinding(declaration, pattern) {
      const variables = sourceCode.getDeclaredVariables(declaration);
      if (pattern.type === 'Identifier') {
        const variable = variables.find((entry) => entry.name === pattern.name);
        if (variable) inspect(variable, 'raw');
      } else if (pattern.type === 'ObjectPattern') {
        // catch ({ message }): the destructured text is the error's text.
        for (const property of pattern.properties) {
          const name = keyName(property);
          const target = property.type === 'Property' && property.value.type === 'AssignmentPattern' ? property.value.left : property.value;
          if (!name || !LEAKY.has(name) || target?.type !== 'Identifier') continue;
          const variable = variables.find((entry) => entry.name === target.name);
          if (variable) inspect(variable, 'message');
        }
      }
    }

    return {
      Program(program) {
        fileApplies ||= hasUseServer(program.body);
      },
      CatchClause(node) {
        if (applies(node) && node.param) inspectBinding(node, node.param);
      },
      CallExpression(node) {
        if (!applies(node)) return;
        const callee = unwrap(node.callee);
        const method = callee.type === 'MemberExpression' ? memberName(callee) : undefined;
        const handler = method === 'catch' ? node.arguments[0] : method === 'then' ? node.arguments[1] : undefined;
        if (!handler || !['ArrowFunctionExpression', 'FunctionExpression'].includes(handler.type) || !handler.params[0]) return;
        inspectBinding(handler, handler.params[0]);
      },
    };
  },
};
