import { isContentId } from '../../lib/content/content-id';
import { ContentReadError } from '../../lib/content/content-error';
import type { PublishedBlogQuery } from './blog-contract';

export const DEFAULT_BLOG_PAGE_SIZE = 12;
export const MAX_BLOG_PAGE_SIZE = 48;
export const MAX_BLOG_QUERY_LENGTH = 120;

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const ALLOWED_QUERY_KEYS = new Set(['tag', 'q', 'page', 'pageSize']);

export { isBlogSlug } from '../../lib/content/article-slug';

function singleParameter(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) throw new ContentReadError('rejected');
  return value;
}

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!POSITIVE_INTEGER_PATTERN.test(value)) throw new ContentReadError('rejected');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum)
    throw new ContentReadError('rejected');
  return parsed;
}

export function readPublishedBlogQuery(
  parameters: Record<string, string | string[] | undefined>,
): PublishedBlogQuery {
  for (const key of Object.keys(parameters)) {
    if (!ALLOWED_QUERY_KEYS.has(key)) throw new ContentReadError('rejected');
  }
  const rawTag = singleParameter(parameters.tag);
  const rawQuery = singleParameter(parameters.q);
  const rawPage = singleParameter(parameters.page);
  const rawPageSize = singleParameter(parameters.pageSize);
  const tag = rawTag === undefined || rawTag === '' ? undefined : rawTag;
  if (tag !== undefined && !isContentId(tag)) throw new ContentReadError('rejected');
  const trimmedQuery = rawQuery?.trim() ?? '';
  if (trimmedQuery.length > MAX_BLOG_QUERY_LENGTH) throw new ContentReadError('rejected');
  const page = positiveInteger(rawPage, 1, 1_000_000);
  const pageSize = positiveInteger(rawPageSize, DEFAULT_BLOG_PAGE_SIZE, MAX_BLOG_PAGE_SIZE);
  return {
    ...(tag ? { tag } : {}),
    ...(trimmedQuery ? { q: trimmedQuery } : {}),
    page,
    pageSize,
  };
}

export function publishedBlogHref(query: {
  tag?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}): string {
  const params = new URLSearchParams();
  if (query.tag) params.set('tag', query.tag);
  const trimmed = query.q?.trim();
  if (trimmed) params.set('q', trimmed);
  if (query.page && query.page > 1) params.set('page', String(query.page));
  if (query.pageSize && query.pageSize !== DEFAULT_BLOG_PAGE_SIZE)
    params.set('pageSize', String(query.pageSize));
  const search = params.toString();
  return search ? `/blog?${search}` : '/blog';
}

export function publishedBlogPostHref(slug: string): string {
  return `/blog/${encodeURIComponent(slug)}`;
}

export function formatBlogDate(value: string, locale: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(timestamp));
  } catch {
    return new Intl.DateTimeFormat('en', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(timestamp));
  }
}
