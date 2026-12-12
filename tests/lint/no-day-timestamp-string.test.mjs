import rule from '../../eslint-rules/no-day-timestamp-string.mjs';
import { errors, tester } from './tester.mjs';

const built = (code) => ({ code, errors: errors('built') });

tester.run('no-day-timestamp-string', rule, {
  valid: [
    // A fixed instant is not built from a day.
    "new Date('2026-01-01T12:00:00Z')",
    'new Date(`2026-01-01T12:00:00Z`)',
    "Date.parse('2026-12-12T09:00:00Z')",
    // Unrelated strings with a time in them, outside date construction.
    'const label = `${a}T12:00`;',
    'console.log(`T12:00 ${x}`)',
    "const key = day + 'T12:00';",
    'element.dataset.at = `${day}T12:00:00Z`;',
    // Date construction that isn't a day plus a time.
    'new Date(year, month, 1)',
    'new Date(value)',
    'new Date(Date.now())',
    'new Date(`${day} 12:00`)',
    'new Date(`Today ${x}`)',
    'new Date(`Tuesday ${x}`)',
    'Date.parse(userInput)',
    "new Date([year, month].join('-'))",
  ],
  invalid: [
    built('new Date(`${day}T12:00:00Z`)'),
    built('new Date(`${day}T00:00:00Z`)'),
    built('new Date(`${day}T12:00`)'),
    built('Date.parse(`${a}T12:00:00Z`)'),
    // Built in pieces.
    built("new Date(day + 'T12:00:00Z')"),
    built("new Date(day + 'T' + '12:00:00Z')"),
    built("new Date(day + 'T' + hour + ':00:00Z')"),
    built('new Date(`${day}T${hh}:00:00Z`)'),
    built('new Date(`${day}T${hh}${mm}`)'),
    built("new Date([day, 'T12:00:00Z'].join(''))"),
    built("new Date([day, 'T', '12:00:00Z'].join(''))"),
    built("Date.parse([a, 'T00:00:00Z'].join(''))"),
    // Through a constant.
    built('const at = `${day}T12:00:00Z`;\nnew Date(at)'),
    built("const at = day + 'T12:00:00Z';\nDate.parse(at)"),
  ],
});
