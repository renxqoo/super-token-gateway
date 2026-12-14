import 'server-only';
const resolutionBranch =
  /^\s*u\("resolution"\)\s*==\s*"([A-Za-z0-9._-]+)"\s*\?\s*tier\(\s*"([A-Za-z0-9._-]+)"\s*,\s*u\("image_count"\)\s*\*\s*(\d+(?:\.\d+)?)\s*\)\s*:\s*/;
const resolutionFallback =
  /^\s*tier\(\s*"([A-Za-z0-9._-]+)"\s*,\s*u\("image_count"\)\s*\*\s*(\d+(?:\.\d+)?)\s*\)\s*$/;

export function resolutionRates(expression: string) {
  const normalized = normalizeResolutionExpression(expression);
  if (normalized === null) return null;
  let rest = normalized.replace(/^v1:/, '');
  const rates = new Map<string, string>();
  while (rest.trimStart().startsWith('u(')) {
    const match = resolutionBranch.exec(rest);
    if (!match || match[1] !== match[2] || rates.has(match[1])) return null;
    rates.set(match[1], match[3]);
    if (rates.size > 16) return null;
    rest = rest.slice(match[0].length);
  }
  const fallback = resolutionFallback.exec(rest);
  if (!fallback || rates.has(fallback[1])) return null;
  return { rates, fallback: { label: fallback[1], rate: fallback[2] } };
}

function normalizeResolutionExpression(expression: string): string | null {
  const groups: boolean[] = [];
  let quoted = false;
  let escaped = false;
  let previous = '';
  let result = '';
  for (const character of expression) {
    if (quoted) {
      result += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') {
      quoted = true;
      result += character;
    } else if (character === '(') {
      const call = /[A-Za-z0-9_]/.test(previous);
      groups.push(call);
      if (call) result += character;
    } else if (character === ')') {
      const call = groups.pop();
      if (call === undefined) return null;
      if (call) result += character;
    } else result += character;
    if (!/\s/.test(character)) previous = character;
  }
  return quoted || groups.length > 0 ? null : result;
}
