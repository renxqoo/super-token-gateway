import 'server-only';
import { isContentTimestamp } from '../../../../lib/content/content-timestamp';
import { ContentReadError } from '../../../../lib/content/server';
import { hasControlCharacters, isRecord } from '../../../../lib/validation';

export function invalidModel(): never {
  throw new ContentReadError('invalid-response');
}

export function record(value: unknown) {
  if (!isRecord(value)) invalidModel();
  return value;
}

export function text(value: unknown, maximum = 100_000) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) invalidModel();
  return value;
}

export function verbatim(value: unknown) {
  if (typeof value !== 'string' || value.length > 100_000) invalidModel();
  return value;
}

export function nullableText(value: unknown) {
  return value === null ? null : text(value);
}

export function flag(value: unknown) {
  if (typeof value !== 'boolean') invalidModel();
  return value;
}

export function integer(value: unknown, minimum = 1) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) invalidModel();
  return value;
}

export function nullableNumber(value: unknown, integral = false) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) invalidModel();
  if (integral && !Number.isSafeInteger(value)) invalidModel();
  return value;
}

export function list<T>(value: unknown, parse: (entry: unknown) => T, maximum = 1000) {
  if (!Array.isArray(value) || value.length > maximum) invalidModel();
  return value.map(parse);
}

export function choice<T extends string>(value: unknown, candidates: readonly T[]): T {
  const found = candidates.find((candidate) => candidate === value);
  if (found === undefined) invalidModel();
  return found;
}

export function choices(value: unknown, allowed: readonly string[]) {
  const result = list(value, (entry) => choice(entry, allowed), allowed.length);
  if (new Set(result).size !== result.length) invalidModel();
  return result;
}

export function timestamp(value: unknown) {
  const result = text(value, 64);
  if (!isContentTimestamp(result)) invalidModel();
  return result;
}

export function nullableTime(value: unknown) {
  return value === null ? null : timestamp(value);
}

export function publicLink(value: unknown): string {
  const result = text(value, 2048);
  if (/[\s\\]/.test(result) || hasControlCharacters(result)) invalidModel();
  if (result.startsWith('/') && !result.startsWith('//')) {
    validateRelativeLink(result);
    return result;
  }
  if (!/^https?:\/\//i.test(result)) invalidModel();
  try {
    const parsed = new URL(result);
    if (!parsed.hostname || parsed.username || parsed.password) invalidModel();
  } catch {
    invalidModel();
  }
  return result;
}

export function nullableLink(value: unknown) {
  return value === null ? null : publicLink(value);
}

export function localeCode(value: unknown) {
  const locale = text(value, 100);
  try {
    if (Intl.getCanonicalLocales(locale)[0] !== locale) invalidModel();
  } catch {
    invalidModel();
  }
  return locale;
}

export function modelSlug(value: unknown) {
  const slug = text(value, 120);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) invalidModel();
  return slug;
}

export function canonicalPath(value: unknown, locale: string, slug: string) {
  if (value !== `/${locale}/models/${slug}`) invalidModel();
  return value;
}

function validateRelativeLink(value: string) {
  try {
    const path = decodeURIComponent(value.split(/[?#]/)[0] ?? '');
    if (
      path.startsWith('//') ||
      path.includes('\\') ||
      hasControlCharacters(path) ||
      path.split('/').some((part) => part === '.' || part === '..')
    )
      invalidModel();
  } catch {
    invalidModel();
  }
}
