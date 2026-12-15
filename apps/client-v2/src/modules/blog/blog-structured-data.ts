import { countRichTextWords } from '../../components/content';
import { breadcrumbNode, organizationId, serializeJsonLd, websiteId } from '../../lib/seo/json-ld';
import type { PublishedBlogPost } from './blog-contract';
import { publishedBlogPostHref } from './blog-query';
import { publicUrl } from '../../lib/seo/page-metadata';

function blogPostingNode(
  post: PublishedBlogPost,
  input: { articleUrl: string; origin: string; locale: string; htmlLang: string },
) {
  const image = post.seo.image?.url ?? post.cover?.url;
  const wordCount = countRichTextWords(post.body);
  const articleSection = post.tags[0]?.title;
  const orgId = organizationId(input.origin);
  return {
    '@type': 'BlogPosting',
    '@id': `${input.articleUrl}#article`,
    headline: post.title,
    description: post.summary || post.seo.description,
    url: input.articleUrl,
    mainEntityOfPage: { '@type': 'WebPage', '@id': input.articleUrl },
    isPartOf: { '@id': websiteId(input.origin, input.locale) },
    inLanguage: input.htmlLang,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    author: {
      '@type': 'Organization',
      '@id': orgId,
      name: 'OneAster',
      url: input.origin,
    },
    publisher: {
      '@type': 'Organization',
      '@id': orgId,
      name: 'OneAster',
      url: input.origin,
      logo: { '@type': 'ImageObject', url: `${input.origin}/oneaster-logo.svg` },
    },
    ...(image ? { image: [image], thumbnailUrl: post.cover?.url ?? image } : {}),
    ...(articleSection ? { articleSection } : {}),
    ...(post.readingTimeMinutes > 0 ? { timeRequired: `PT${post.readingTimeMinutes}M` } : {}),
    ...(wordCount > 0 ? { wordCount } : {}),
    ...(post.tags.length > 0 ? { keywords: post.tags.map((tag) => tag.title).join(', ') } : {}),
  };
}

export function serializePublishedBlogStructuredData(
  post: PublishedBlogPost,
  locale: string,
  {
    origin,
    htmlLang,
    blogLabel,
    homeLabel,
    preview = false,
  }: {
    origin: string | null;
    htmlLang: string;
    blogLabel: string;
    homeLabel: string;
    preview?: boolean;
  },
): string | null {
  if (preview || !origin || !post.seo.allowIndex) return null;
  const homeUrl = publicUrl(origin, locale, '/');
  const blogUrl = publicUrl(origin, locale, '/blog');
  const articleUrl = publicUrl(origin, locale, publishedBlogPostHref(post.slug));
  const payload = {
    '@context': 'https://schema.org',
    '@graph': [
      blogPostingNode(post, { articleUrl, origin, locale, htmlLang }),
      breadcrumbNode(articleUrl, [
        { name: homeLabel, url: homeUrl },
        { name: blogLabel, url: blogUrl },
        { name: post.title, url: articleUrl },
      ]),
    ],
  };
  return serializeJsonLd(payload);
}
