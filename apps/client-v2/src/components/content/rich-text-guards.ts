export function invalid(): never {
  throw new Error('Invalid public rich text protocol');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return invalid();
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  return value;
}

export function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid();
}

export function choice<Value extends string>(value: unknown, allowed: readonly Value[]): Value {
  const found = allowed.find((entry) => entry === value);
  if (found === undefined) return invalid();
  return found;
}

function hasControlCharacters(value: string) {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159);
  });
}

export function safeUrl(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 2048 ||
    /[\s\\]/u.test(value) ||
    hasControlCharacters(value)
  )
    return invalid();
  if (value.startsWith('/') && !value.startsWith('//')) {
    return safeRelativeUrl(value);
  }
  if (/^(?:mailto|tel):[^/?#]/i.test(value)) return value;
  if (!/^https?:\/\//i.test(value)) return invalid();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return invalid();
  }
  if (parsed.username || parsed.password || !parsed.hostname) return invalid();
  return value;
}

function safeRelativeUrl(value: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return invalid();
  }
  const segments = decoded.split(/[?#]/)[0]?.split('/') ?? [];
  if (
    decoded.startsWith('//') ||
    decoded.includes('\\') ||
    hasControlCharacters(decoded) ||
    segments.some((part) => part === '.' || part === '..')
  )
    return invalid();
  return value;
}
