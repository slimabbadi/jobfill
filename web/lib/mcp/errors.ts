/**
 * What is safe to log when a tool fails.
 *
 * Drizzle's message holds the SQL and its bound parameters, and pg's can hold connection detail, so
 * no part of `message` is logged. The error's class names and, when the database supplied one, its
 * SQLSTATE code are enough to tell an operator what kind of failure happened.
 */
export function errorLabel(error: unknown): string {
  const names: string[] = [];
  const codes: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const { name, code } = current as { name?: unknown; code?: unknown };
    const constructor = (current as { constructor?: { name?: unknown } }).constructor?.name;
    // Error subclasses do not always set `name` (DrizzleQueryError leaves it as "Error"), so the
    // class name is the useful label when the instance name is generic.
    const label = typeof name === 'string' && name !== 'Error' && name !== 'error' ? name : constructor;
    if (typeof label === 'string' && /^[A-Za-z][\w.]{0,40}$/.test(label) && !names.includes(label)) {
      names.push(label);
    }
    if (typeof code === 'string' && (/^[0-9A-Z]{5}$/.test(code) || /^[A-Z][A-Z0-9_]{2,30}$/.test(code)) && !codes.includes(code)) {
      codes.push(code);
    }
    current = (current as { cause?: unknown }).cause;
  }
  const label = names.join(' < ') || 'unlabelled error';
  return codes.length ? `${label} (${codes.join(', ')})` : label;
}
