import { getPageInterface } from '../../../i18n/server';
import { pageMessages } from '../../../i18n/page-messages';
import { DEFAULT_LOCALE } from '../../../i18n/locale-registry';
import { readSiteOrigin } from '../../../lib/config/site-origin';
import { ContentReadError } from '../../../lib/content/server';
import {
  getPublishedBlogCatalog,
  MAX_BLOG_PAGE_SIZE,
  publishedBlogPostHref,
  type PublishedBlogPostSummary,
} from '../../../modules/blog/server';
import { publicUrl } from '../../../lib/seo/page-metadata';

export async function GET() {
  const origin = readSiteOrigin();
  if (!origin) return unavailable();
  try {
    const catalog = await getPublishedBlogCatalog(DEFAULT_LOCALE, {
      page: 1,
      pageSize: MAX_BLOG_PAGE_SIZE,
    });
    const copy = pageMessages((await getPageInterface(DEFAULT_LOCALE)).messages, 'blogPage');
    if (!copy) return unavailable();
    const blogUrl = publicUrl(origin, DEFAULT_LOCALE, '/blog');
    const feedUrl = `${origin}/blog/rss.xml`;
    const items = catalog.posts.map((post) => serializeRssItem(post, origin)).join('\n');
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
      '  <channel>',
      `    <title>${escapeXml(`${copy.title} — OneAster`)}</title>`,
      `    <link>${escapeXml(blogUrl)}</link>`,
      `    <description>${escapeXml(copy.description)}</description>`,
      '    <language>en</language>',
      `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml"/>`,
      items,
      '  </channel>',
      '</rss>',
    ].join('\n');
    return new Response(xml, {
      headers: {
        'Content-Type': 'application/rss+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (!(error instanceof ContentReadError)) throw error;
    return unavailable();
  }
}

function serializeRssItem(post: PublishedBlogPostSummary, origin: string) {
  const link = publicUrl(origin, DEFAULT_LOCALE, publishedBlogPostHref(post.slug));
  const pubDate = new Date(post.publishedAt).toUTCString();
  const categories = post.tags
    .map((tag) => `      <category>${escapeXml(tag.title)}</category>`)
    .join('\n');
  return [
    '    <item>',
    `      <title>${escapeXml(post.title)}</title>`,
    `      <link>${escapeXml(link)}</link>`,
    `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
    `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
    ...(post.summary ? [`      <description>${escapeXml(post.summary)}</description>`] : []),
    ...(categories ? [categories] : []),
    '    </item>',
  ].join('\n');
}

function unavailable() {
  return new Response('Published blog feed is unavailable\n', {
    status: 503,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
