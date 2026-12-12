// Small AST helpers shared by the local rules.

/** Strips wrappers that don't change what a value is: `(x as T)`, `x!`, `a?.b`. */
export function unwrap(node) {
  let current = node;
  while (current && ['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'TSTypeAssertion', 'ChainExpression'].includes(current.type)) {
    current = current.expression;
  }
  return current;
}

/** The text of a string literal or an expressionless template literal, else undefined. */
export function staticString(node) {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked ?? undefined;
  return undefined;
}

/** `a.b`, `a?.b` and `a['b']` all name `b`; `a[b]` names nothing. */
export function memberName(member) {
  if (member.type !== 'MemberExpression') return undefined;
  if (!member.computed) return member.property.type === 'Identifier' ? member.property.name : undefined;
  return staticString(member.property);
}

/** The name an object-literal or pattern property uses: `{ a }`, `{ 'a': x }`, `{ ['a']: x }`. */
export function keyName(property) {
  if (property.type !== 'Property') return undefined;
  if (!property.computed) {
    if (property.key.type === 'Identifier') return property.key.name;
    return staticString(property.key);
  }
  return staticString(property.key);
}

/** The scope-analysis variable an identifier refers to, if it is declared anywhere. */
export function variableOf(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
  return undefined;
}

export const isFunction = (node) =>
  node && (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration');
