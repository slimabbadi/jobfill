import { addressParser, type Email } from 'postal-mime';

const MAX_AUTH_HEADER_CHARS = 8192;

// Cloudflare's RFC 8601 fields can contain nested comments and quoted property values.
// Neither can introduce a result separator or an authentication property.
function authenticationResults(value: string) {
  if (value.length > MAX_AUTH_HEADER_CHARS) return null;
  const clauses: string[][] = [[]];
  const token = /[ \t]+|"(?:[^"\\\x00-\x1f]|\\[^\r\n])*"|[^ \t();="\\\x00-\x1f\x7f]+|[;=(]/y;
  let commentDepth = 0;
  for (let offset = 0; offset < value.length;) {
    if (commentDepth) {
      const character = value[offset++];
      if (character === '\\') offset++;
      if (character === '(') commentDepth++;
      if (character === ')') commentDepth--;
      continue;
    }
    token.lastIndex = offset;
    const match = token.exec(value)?.[0];
    if (!match) return null;
    offset = token.lastIndex;
    if (match === '(') commentDepth = 1;
    else if (match === ';') clauses.push([]);
    else if (match.trim()) clauses[clauses.length - 1].push(match.toLowerCase());
  }
  return commentDepth ? null : clauses;
}

export function authenticatesFromDomain(email: Email, domain: string): boolean {
  if (!domain) return false;
  const from = email.headers.filter(({ key }) => key === 'from');
  if (from.length !== 1 || addressParser(from[0].value).length !== 1) return false;

  // PostalMime preserves the order of the raw fields. Cloudflare prepends its result.
  const first = email.headers.find(({ key }) => key === 'authentication-results');
  const clauses = first && authenticationResults(first.value);
  if (!clauses) return false;
  const [service, ...results] = clauses;
  if (service[0] !== 'mx.cloudflare.net' || service.length > 2 || (service.length === 2 && service[1] !== '1')) return false;

  let authenticatedDomain: string | undefined;
  for (const [method, equals, result, ...properties] of results) {
    if (!method || !result || !/^[a-z][a-z0-9-]*(?:\/1)?$/.test(method) ||
        equals !== '=' || !/^[a-z][a-z0-9-]*$/.test(result)) return false;
    const dmarc = method === 'dmarc' || method === 'dmarc/1';
    if (dmarc && (result !== 'pass' || authenticatedDomain)) return false;
    if (properties.length % 3 !== 0) return false;
    for (let index = 0; index < properties.length; index += 3) {
      const [name, assignment, value] = properties.slice(index, index + 3);
      if (!/^(?:reason|[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*)$/.test(name) || assignment !== '=' || value === '=') return false;
      if (dmarc && name === 'header.from') {
        if (authenticatedDomain) return false;
        authenticatedDomain = value.startsWith('"') ? value.slice(1, -1) : value;
      }
    }
    if (dmarc && !authenticatedDomain) return false;
  }
  return authenticatedDomain === domain;
}
