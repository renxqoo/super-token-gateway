import 'server-only';
import { parsePublicRichText } from '../../../components/content';
import { isContentId } from '../../../lib/content/content-id';
import {
  ContentReadError,
  parseContentMedia,
  richTextMediaBindings,
  richTextRelationBindings,
} from '../../../lib/content/server';
import {
  contentChoice,
  contentFlag,
  contentInteger,
  contentList,
  contentLocale,
  contentRecord,
  contentText,
  contentTime,
  contentVerbatim,
  invalidContent,
  uniqueContent,
  type PublicAsset,
  type PublicSeo,
} from '../../site/server';
import type {
  PublishedBlogCatalog,
  PublishedBlogDetail,
  PublishedBlogPost,
  PublishedBlogPostSummary,
  PublishedBlogTag,
  PublishedBlogTagFacet,
  PublishedBlogTranslation,
} from '../blog-contract';
import { isBlogSlug, publishedBlogPostHref } from '../blog-query';
import { parseArticleBlock } from '../article-blocks/article-blocks.server';

function parseBlogCover(value: unknown, preview: boolean): PublicAsset | null {
  if (value === null || value === undefined) return null;
  const media = parseContentMedia(value, preview);
  const mimeType = contentChoice(media.mimeType, [
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/avif',
    'image/gif',
  ]);
  return {
    url: media.url,
    alt: media.alt,
    decorative: media.alt === '',
    width: media.width,
    height: media.height,
    mimeType,
  };
}

function parseBlogTag(value: unknown): PublishedBlogTag {
  const source = contentRecord(value);
  if (!isContentId(source.id)) invalidContent();
  return {
    id: source.id,
    title: contentText(source.title),
  };
}

function parseBlogTagFacet(value: unknown): PublishedBlogTagFacet {
  const source = contentRecord(value);
  const tag = parseBlogTag(source);
  return {
    ...tag,
    count: contentInteger(source.count, 0),
  };
}

function parseRequiredTime(value: unknown): string {
  const parsed = contentTime(value);
  if (parsed === null) invalidContent();
  return parsed;
}

export function parseBlogPostSummary(value: unknown, preview = false): PublishedBlogPostSummary {
  const source = contentRecord(value);
  if (!isContentId(source.id) || !isContentId(source.versionId)) invalidContent();
  const slug = contentText(source.slug, 128);
  if (!isBlogSlug(slug)) invalidContent();
  const title = contentText(source.title);
  const summary = contentVerbatim(source.summary).trim();
  const tags = uniqueContent(contentList(source.tags, parseBlogTag, 2000), (entry) => entry.id);
  const cover = parseBlogCover(source.cover, preview);
  const publishedAt = parseRequiredTime(source.publishedAt);
  const updatedAt = parseRequiredTime(source.updatedAt);
  const readingTimeMinutes = contentInteger(source.readingTimeMinutes, 0);
  return {
    id: source.id,
    versionId: source.versionId,
    slug,
    title,
    summary,
    tags,
    cover,
    publishedAt,
    updatedAt,
    readingTimeMinutes,
  };
}

function parseBlogSeo(value: unknown, canonicalPath: string, preview: boolean): PublicSeo {
  const source = contentRecord(value);
  if (source.canonicalPath !== canonicalPath) invalidContent();
  const title = contentText(source.title);
  const description = contentVerbatim(source.description).trim();
  const image = parseBlogCover(source.image, preview);
  const allowIndex = contentFlag(source.allowIndex);
  if (preview && allowIndex) invalidContent();
  return {
    title,
    description,
    canonicalPath,
    allowIndex,
    ...(image ? { image } : {}),
  };
}

function parseBlogTranslation(value: unknown): PublishedBlogTranslation {
  const source = contentRecord(value);
  const locale = contentLocale(source.locale);
  const slug = contentText(source.slug, 128);
  if (!isBlogSlug(slug)) invalidContent();
  const expectedPath = `/${locale}${publishedBlogPostHref(slug)}`;
  if (source.canonicalPath !== expectedPath) invalidContent();
  return {
    locale,
    slug,
    canonicalPath: expectedPath,
    allowIndex: contentFlag(source.allowIndex),
    contentUpdatedAt: parseRequiredTime(source.updatedAt),
  };
}

export function parseBlogPost(
  value: unknown,
  { locale, slug, preview = false }: { locale: string; slug: string; preview?: boolean },
): PublishedBlogPost {
  const source = contentRecord(value);
  const summary = parseBlogPostSummary(source, preview);
  if (summary.slug !== slug) invalidContent();
  const media = richTextMediaBindings(source.media, preview);
  const relations = richTextRelationBindings(source.relations);
  let body;
  try {
    body = parsePublicRichText(source.body, {
      media,
      relations,
      parseExtension: parseArticleBlock,
    });
  } catch {
    throw new ContentReadError('invalid-response');
  }
  if (!body) invalidContent();
  const canonicalPath = `/${locale}${publishedBlogPostHref(slug)}`;
  const seo = parseBlogSeo(source.seo, canonicalPath, preview);
  const translations = uniqueContent(
    contentList(source.translations, parseBlogTranslation, 100),
    (entry) => entry.locale,
  );
  if (!preview) {
    const own = translations.find((entry) => entry.locale === locale);
    if (!own || own.canonicalPath !== canonicalPath) invalidContent();
  }
  return {
    ...summary,
    body,
    seo,
    translations,
  };
}

export function parseBlogCatalog(
  value: unknown,
  expected: { page: number; pageSize: number },
): PublishedBlogCatalog {
  const source = contentRecord(value);
  const paginationSource = contentRecord(source.pagination);
  const page = contentInteger(paginationSource.page, 1);
  const pageSize = contentInteger(paginationSource.pageSize, 1);
  const total = contentInteger(paginationSource.total, 0);
  const totalPages = contentInteger(paginationSource.totalPages, 0);
  const posts = uniqueContent(
    contentList(source.posts, (entry) => parseBlogPostSummary(entry, false), 100),
    (entry) => entry.id,
  );
  if (
    page !== expected.page ||
    pageSize !== expected.pageSize ||
    totalPages !== Math.ceil(total / pageSize) ||
    posts.length !== Math.max(0, Math.min(pageSize, total - (page - 1) * pageSize))
  )
    invalidContent();
  const facetsSource = contentRecord(source.facets);
  const tags = uniqueContent(
    contentList(facetsSource.tags, parseBlogTagFacet),
    (entry) => entry.id,
  );
  return {
    posts,
    pagination: { page, pageSize, total, totalPages },
    facets: { tags },
  };
}

export function parseBlogDetail(
  value: unknown,
  input: { locale: string; slug: string; preview?: boolean },
): PublishedBlogDetail {
  const source = contentRecord(value);
  const preview = input.preview ?? false;
  const post = parseBlogPost(source.post, { locale: input.locale, slug: input.slug, preview });
  const related = uniqueContent(
    contentList(source.related, (entry) => parseBlogPostSummary(entry, preview), 3),
    (entry) => entry.id,
  );
  if (related.some((entry) => entry.id === post.id)) invalidContent();
  return { post, related };
}
