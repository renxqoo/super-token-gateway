import 'server-only';
import { isContentTimestamp } from '../../../lib/content/content-timestamp';
import { ContentReadError } from '../../../lib/content/server';
import { hasControlCharacters, isRecord } from '../../../lib/validation';

export function invalidContent(): never {
  throw new ContentReadError('invalid-response');
}
export function contentRecord(value: unknown) {
  if (!isRecord(value)) invalidContent();
  return value;
}
export function contentText(value: unknown, max = 100_000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalidContent();
  return value;
}
export function contentVerbatim(value: unknown, max = 100_000) {
  if (typeof value !== 'string' || value.length > max) invalidContent();
  return value;
}
export function contentNullableText(value: unknown) {
  return value === null ? null : contentText(value);
}
export function contentFlag(value: unknown) {
  if (typeof value !== 'boolean') invalidContent();
  return value;
}
export function contentInteger(value: unknown, minimum = 0) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
    invalidContent();
  return value;
}
export function contentList<T>(value: unknown, parse: (value: unknown) => T, max = 1000) {
  if (!Array.isArray(value) || value.length > max) invalidContent();
  return value.map((entry) => parse(entry));
}
export function contentChoice<const T extends string>(value: unknown, choices: readonly T[]): T {
  const result = choices.find((item) => item === value);
  if (result === undefined) invalidContent();
  return result;
}
export function contentId(value: unknown) {
  const result = contentText(value, 120);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(result)) invalidContent();
  return result;
}
export function contentLocale(value: unknown) {
  const result = contentText(value, 100);
  try {
    if (Intl.getCanonicalLocales(result)[0] !== result) invalidContent();
  } catch {
    invalidContent();
  }
  return result;
}
export function contentTime(value: unknown) {
  if (value === null) return null;
  const result = contentText(value, 64);
  if (!isContentTimestamp(result)) invalidContent();
  return result;
}
export function contentUrl(value: unknown) {
  const result = contentText(value, 2048);
  if (/[\s\\]/.test(result) || hasControlCharacters(result)) invalidContent();
  if (result.startsWith('/') && !result.startsWith('//')) {
    validateInternalPath(result);
    return result;
  }
  if (!/^https?:\/\//i.test(result)) invalidContent();
  try {
    const parsed = new URL(result);
    if (!parsed.hostname || parsed.username || parsed.password) invalidContent();
  } catch {
    invalidContent();
  }
  return result;
}
export function validateInternalPath(value: string) {
  try {
    const decoded = decodeURIComponent(value);
    const path = decoded.split(/[?#]/)[0] ?? '';
    if (
      !path.startsWith('/') ||
      path.startsWith('//') ||
      /[\\]/.test(decoded) ||
      hasControlCharacters(decoded) ||
      path.split('/').some((part) => part === '.' || part === '..')
    )
      invalidContent();
  } catch {
    invalidContent();
  }
}
export function uniqueContent<T>(values: T[], key: (value: T) => string) {
  if (new Set(values.map(key)).size !== values.length) invalidContent();
  return values;
}
export function contentStrings<K extends string>(
  value: unknown,
  keys: readonly K[],
): Record<K, string> {
  const source = contentRecord(value);
  const result = Object.fromEntries(keys.map((key) => [key, contentText(source[key])]));
  if (!hasContentStrings(result, keys)) invalidContent();
  return result;
}
export function contentPair(value: unknown): [string, string] {
  const values = contentList(value, contentText, 2);
  const [first, second] = values;
  if (values.length !== 2 || first === undefined || second === undefined) invalidContent();
  return [first, second];
}

function hasContentStrings<K extends string>(
  value: Record<string, string>,
  keys: readonly K[],
): value is Record<K, string> {
  return keys.every((key) => typeof value[key] === 'string');
}
