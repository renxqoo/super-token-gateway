import type { Metadata } from 'next';
import { createPageMetadata, indexableRobots, type SeoLanguage } from '../../lib/seo/page-metadata';
import type { PublishedBlogPost } from './blog-contract';
import { publishedBlogPostHref } from './blog-query';

function indexableTranslations(post: PublishedBlogPost, languages: readonly SeoLanguage[]) {
  const enabled = new Set(languages.map((language) => language.code));
  return post.translations
    .filter((entry) => entry.allowIndex && enabled.has(entry.locale))
    .map((entry) => ({
      locale: entry.locale,
      path: publishedBlogPostHref(entry.slug),
    }));
}

export function publishedBlogPostMetadata(
  post: PublishedBlogPost,
  locale: string,
  {
    origin,
    languages,
    preview = false,
  }: {
    origin: string | null;
    languages: readonly SeoLanguage[];
    preview?: boolean;
  },
): Metadata {
  const description = post.seo.description || post.summary || undefined;
  if (preview)
    return {
      title: { absolute: post.seo.title },
      description,
      referrer: 'no-referrer',
      robots: { index: false, follow: false },
    };
  const metadata = createPageMetadata({
    title: post.seo.title,
    description,
    locale,
    path: publishedBlogPostHref(post.slug),
    translations: indexableTranslations(post, languages),
    origin,
    languages,
    image: post.seo.image ?? post.cover,
    brandSuffix: false,
    ogKicker: post.tags[0]?.title.toUpperCase() ?? 'BLOG',
  });
  return {
    ...metadata,
    title: { absolute: post.seo.title },
    openGraph: {
      ...metadata.openGraph,
      type: 'article',
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt,
    },
    robots: indexableRobots(Boolean(origin) && post.seo.allowIndex),
  };
}
