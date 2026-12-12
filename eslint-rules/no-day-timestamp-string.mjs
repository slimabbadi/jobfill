// `new Date(`${day}T12:00:00Z`)` is UTC noon, which is not the owner's noon, and today it can sit in the future.
// Stored moments come from `dayMoment`; day arithmetic and UTC formatting from the calendar-day helpers in
// src/lib/calendar-day.ts. The rule reports date construction (`new Date(x)`, `Date.parse(x)`) whose argument is
// assembled from a dynamic part and a time part, however it is assembled: a template, `+`, `[a, b].join('')`, or a
// const holding one of those. Fixed dates such as '2026-01-01T12:00:00Z' and unrelated strings are left alone.
//   // eslint-disable-next-line jobfill/no-day-timestamp-string -- <why this is a fixed instant, not a day>
import { staticString, unwrap, variableOf } from './util.mjs';

const DYNAMIC = '\u0000';
// A time part: T, two digits (or something dynamic standing in for them), then a colon, end, or more dynamic text.
const TIME_PART = /T(?:\d{2}|\u0000{1,2})(?::|\u0000|$)/;

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      built: "Don't build a day timestamp from a string. Use dayMoment(day) for a stored moment, or calendarDay(day) for UTC day arithmetic and formatting.",
    },
  },
  create(context) {
    const { sourceCode } = context;

    /** The text a value is made of, with DYNAMIC standing for every part that isn't known. */
    function textOf(node, depth = 0) {
      const value = unwrap(node);
      if (!value || depth > 4) return DYNAMIC;
      const text = staticString(value);
      if (text !== undefined) return text;
      switch (value.type) {
        case 'TemplateLiteral':
          return value.quasis.map((quasi, i) =>
            (quasi.value.cooked ?? '') + (i < value.expressions.length ? textOf(value.expressions[i], depth + 1) : '')).join('');
        case 'BinaryExpression':
          return value.operator === '+' ? textOf(value.left, depth + 1) + textOf(value.right, depth + 1) : DYNAMIC;
        case 'CallExpression': {
          const callee = unwrap(value.callee);
          if (callee.type === 'MemberExpression' && !callee.computed && callee.property.name === 'join'
            && unwrap(callee.object).type === 'ArrayExpression') {
            const separator = value.arguments[0] ? staticString(value.arguments[0]) ?? DYNAMIC : ',';
            return unwrap(callee.object).elements.map((element) => (element ? textOf(element, depth + 1) : '')).join(separator);
          }
          return DYNAMIC;
        }
        case 'Identifier': {
          const variable = variableOf(sourceCode, value);
          const [def] = variable?.defs ?? [];
          const assigned = variable?.references.filter((ref) => ref.isWrite()).length ?? 0;
          if (def?.type === 'Variable' && def.node.init && def.node.id.type === 'Identifier' && assigned === 1) {
            return textOf(def.node.init, depth + 1);
          }
          return DYNAMIC;
        }
        default:
          return DYNAMIC;
      }
    }

    function check(argument) {
      if (!argument) return;
      const text = textOf(argument);
      if (text.includes(DYNAMIC) && TIME_PART.test(text)) context.report({ node: argument, messageId: 'built' });
    }

    return {
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'Date') check(node.arguments[0]);
      },
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (callee.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier'
          && callee.object.name === 'Date' && callee.property.name === 'parse') check(node.arguments[0]);
      },
    };
  },
};
