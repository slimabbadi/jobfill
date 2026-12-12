// A deleted job stays in the table with `deleted_at` set, so a device that syncs later can't bring it back (see the
// comment on `jobs.deletedAt` in web/lib/db/schema.ts). The rule resolves the Drizzle `jobs` table through
// imports, aliases (`const t = jobs`), namespace members (`schema.jobs`, `schema['jobs']`) and destructuring,
// so `db.delete(t)` is caught, while `Map.delete(jobs)` on an unrelated `jobs` is not. It also reads static SQL
// handed to a database API (`sql` tags, and string or template arguments of execute/query/run/raw), including
// schema-qualified names: `delete from public.jobs`, `truncate "jobs"`. Strings elsewhere are ignored.
// Purges belong in web/lib/purge-jobs.ts, the one file the config exempts.
//   // eslint-disable-next-line jobfill/no-job-hard-delete -- <why this can't be a tombstone>
import { keyName, memberName, staticString, unwrap, variableOf } from './util.mjs';

const SCHEMA_SOURCE = /(^|\/)schema(\.[cm]?[jt]s)?$/;
const SQL_METHODS = new Set(['execute', 'query', 'run', 'raw', 'unsafe']);
const HARD_DELETE = /\b(?:delete\s+from|truncate(?:\s+table)?)\s+(?:only\s+)?(?:"?\w+"?\s*\.\s*)?"?jobs"?(?![\w$])/i;

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      table: 'Never hard-delete jobs: set deletedAt so sync can\'t resurrect the job. Purges belong in web/lib/purge-jobs.ts.',
      sql: 'This SQL hard-deletes jobs: set deleted_at instead so sync can\'t resurrect the job. Purges belong in web/lib/purge-jobs.ts.',
    },
  },
  create(context) {
    const { sourceCode } = context;

    const importOf = (def) => (def.type === 'ImportBinding' && SCHEMA_SOURCE.test(def.parent.source.value) ? def.node : undefined);

    function isSchemaNamespace(node, depth = 0) {
      const value = unwrap(node);
      if (value?.type !== 'Identifier' || depth > 4) return false;
      return (variableOf(sourceCode, value)?.defs ?? []).some((def) => {
        if (importOf(def)?.type === 'ImportNamespaceSpecifier') return true;
        return def.type === 'Variable' && def.node.id.type === 'Identifier' && !!def.node.init && isSchemaNamespace(def.node.init, depth + 1);
      });
    }

    function isJobsTable(node, depth = 0) {
      const value = unwrap(node);
      if (!value || depth > 4) return false;
      if (value.type === 'MemberExpression') return memberName(value) === 'jobs' && isSchemaNamespace(value.object);
      if (value.type !== 'Identifier') return false;
      return (variableOf(sourceCode, value)?.defs ?? []).some((def) => {
        const specifier = importOf(def);
        if (specifier) return specifier.type === 'ImportSpecifier' && specifier.imported.name === 'jobs';
        if (def.type !== 'Variable' || !def.node.init) return false;
        if (def.node.id.type === 'Identifier') return isJobsTable(def.node.init, depth + 1);
        // const { jobs: t } = schema
        if (def.node.id.type !== 'ObjectPattern' || !isSchemaNamespace(def.node.init)) return false;
        return def.node.id.properties.some((property) => {
          const target = property.type === 'Property' && property.value.type === 'AssignmentPattern' ? property.value.left : property.value;
          return keyName(property) === 'jobs' && target?.type === 'Identifier' && target.name === value.name;
        });
      });
    }

    /** SQL text of a template, with `${jobs}` read as the table name. */
    function sqlText(template) {
      return template.quasis.map((quasi, i) => {
        const expression = template.expressions[i];
        return (quasi.value.cooked ?? '') + (expression ? (isJobsTable(expression) ? 'jobs' : '?') : '');
      }).join('');
    }

    const checkSql = (node, text) => {
      if (HARD_DELETE.test(text)) context.report({ node, messageId: 'sql' });
    };

    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        const method = callee.type === 'MemberExpression' ? memberName(callee) : callee.type === 'Identifier' ? callee.name : undefined;
        if (method === 'delete' && callee.type === 'MemberExpression' && isJobsTable(node.arguments[0])) {
          context.report({ node, messageId: 'table' });
          return;
        }
        const [argument] = node.arguments;
        if (!argument || !(SQL_METHODS.has(method) || (callee.type === 'Identifier' && callee.name === 'sql'))) return;
        const text = staticString(argument);
        if (text !== undefined) checkSql(argument, text);
        else if (argument.type === 'TemplateLiteral') checkSql(argument, sqlText(argument));
      },
      TaggedTemplateExpression(node) {
        const tag = unwrap(node.tag);
        const name = tag.type === 'Identifier' ? tag.name : memberName(tag);
        if (name === 'sql') checkSql(node, sqlText(node.quasi));
      },
    };
  },
};
