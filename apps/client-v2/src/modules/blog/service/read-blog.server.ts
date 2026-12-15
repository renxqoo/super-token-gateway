import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { parseContentEnvelope } from '../../../lib/content/content-envelope';
import { readContentResponse } from '../../../lib/content/content-http.server';
import { isContentTimestamp } from '../../../lib/content/content-timestamp';
import { ContentReadError, readPublicEnvelope } from '../../../lib/content/server';
import { PREVIEW_COOKIE, validPreviewGrant } from '../../model-content';
import { contentLocale } from '../../site/server';
import type {
  PublishedBlogCatalog,
  PublishedBlogDetail,
  PublishedBlogQuery,
} from '../blog-contract';
import { DEFAULT_BLOG_PAGE_SIZE, isBlogSlug } from '../blog-query';
import { parseBlogCatalog, parseBlogDetail } from './parse-blog.server';

function validLocale(value: string): string {
  try {
    return contentLocale(value);
  } catch {
    throw new ContentReadError('rejected');
  }
}

function validSlug(value: string): string {
  if (!isBlogSlug(value)) throw new ContentReadError('rejected');
  return value;
}

export async function getPublishedBlogCatalog(
  locale: string,
  query: Partial<PublishedBlogQuery> = {},
  { signal }: { signal?: AbortSignal } = {},
): Promise<PublishedBlogCatalog> {
  const normalizedLocale = validLocale(locale);
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? DEFAULT_BLOG_PAGE_SIZE;
  const params: Record<string, string> = {
    locale: normalizedLocale,
    page: String(page),
    pageSize: String(pageSize),
  };
  if (query.tag) params.tag = query.tag;
  if (query.q) params.q = query.q;
  const { data } = await readPublicEnvelope('/v1/public/blog', params, signal);
  return parseBlogCatalog(data, { page, pageSize });
}

export const getPublishedBlogPost = cache(
  async (locale: string, slug: string, signal?: AbortSignal): Promise<PublishedBlogDetail> => {
    const normalizedLocale = validLocale(locale);
    const normalizedSlug = validSlug(slug);
    const { data } = await readPublicEnvelope(
      `/v1/public/blog/${encodeURIComponent(normalizedSlug)}`,
      { locale: normalizedLocale },
      signal,
    );
    return parseBlogDetail(data, {
      locale: normalizedLocale,
      slug: normalizedSlug,
      preview: false,
    });
  },
);

export async function readBlogPreviewPage(
  slug: string,
  locale: string,
  { grant, signal }: { grant: string; signal?: AbortSignal },
) {
  let normalizedLocale: string;
  let normalizedSlug: string;
  try {
    normalizedLocale = validLocale(locale);
    normalizedSlug = validSlug(slug);
  } catch {
    throw new ContentReadError('configuration');
  }
  if (!validPreviewGrant(grant)) throw new ContentReadError('configuration');
  const response = await readContentResponse(
    `/v1/preview/blog/${encodeURIComponent(normalizedSlug)}`,
    { locale: normalizedLocale },
    { grant, signal },
  );
  const { expiresAt } = response;
  if (!isContentTimestamp(expiresAt)) throw new ContentReadError('invalid-response');
  const maxAge = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);
  if (maxAge <= 0 || maxAge > 600) throw new ContentReadError('rejected');
  const envelope = parseContentEnvelope(response.value, normalizedLocale);
  const detail = parseBlogDetail(envelope.data, {
    locale: normalizedLocale,
    slug: normalizedSlug,
    preview: true,
  });
  return {
    locale: normalizedLocale,
    expiresAt,
    maxAge,
    preview: true,
    ...detail,
  };
}

export const readBlogPage = cache(async (locale: string, slug: string) => {
  const grant = (await cookies()).get(PREVIEW_COOKIE)?.value;
  if (validPreviewGrant(grant)) {
    try {
      return await readBlogPreviewPage(slug, locale, { grant });
    } catch (error) {
      if (!(error instanceof ContentReadError) || !['rejected', 'not-found'].includes(error.reason))
        throw error;
    }
  }
  return { ...(await getPublishedBlogPost(locale, slug)), preview: false };
});
