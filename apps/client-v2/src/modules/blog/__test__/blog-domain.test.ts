import { describe, expect, it } from 'vitest';
import type { PublicRichText } from '../../../components/content';
import { readBlogPathSlug } from '../../../lib/content/article-slug';
import { publishedBlogPostMetadata } from '../blog-metadata';
import {
  DEFAULT_BLOG_PAGE_SIZE,
  formatBlogDate,
  isBlogSlug,
  publishedBlogHref,
  publishedBlogPostHref,
  readPublishedBlogQuery,
} from '../blog-query';
import { serializePublishedBlogStructuredData } from '../blog-structured-data';
import { extractBlogToc } from '../blog-toc';
import { pageMessages } from '../../../i18n/page-messages';
import { testMessages } from '../../../i18n/testing/messages';
import { BLOG_TAG_GUIDES_ID, createBlogDetail } from '../testing';

describe('blog query and slug helpers', () => {
  it('round-trips multilingual slugs through one URL segment and rejects malformed route keys', () => {
    for (const slug of [
      'a',
      'My_Guide',
      '版本-一',
      'e\u0301',
      '界'.repeat(128),
      `~${BLOG_TAG_GUIDES_ID}`,
    ]) {
      expect(isBlogSlug(slug)).toBe(true);
      const url = new URL(publishedBlogPostHref(slug), 'https://oneaster.ai');
      expect(url.pathname.split('/')).toHaveLength(3);
      expect(readBlogPathSlug(url.pathname.split('/')[2] ?? '')).toBe(slug);
      expect(readBlogPathSlug(slug)).toBe(slug);
      expect(decodeURIComponent(url.pathname.split('/')[2] ?? '')).toBe(slug);
    }
    for (const invalid of ['', 'Release Notes', '../secret', 'x/y', 'x%2Fy', 'a'.repeat(129)]) {
      expect(isBlogSlug(invalid)).toBe(false);
      expect(readBlogPathSlug(invalid)).toBeNull();
    }
  });

  it('preserves normalized queries across canonical URL serialization', () => {
    for (const tag of [undefined, BLOG_TAG_GUIDES_ID]) {
      for (const q of [undefined, '  ', ' 中文 + links?/☕ ', '𠀀'.repeat(60)]) {
        for (const page of [undefined, 1, 2, 1_000_000]) {
          for (const pageSize of [undefined, 1, 12, 48]) {
            const href = publishedBlogHref({ tag, q, page, pageSize });
            const url = new URL(href, 'https://oneaster.ai');
            const parsed = readPublishedBlogQuery(Object.fromEntries(url.searchParams));
            expect(parsed).toEqual({
              ...(tag ? { tag } : {}),
              ...(q?.trim() ? { q: q.trim() } : {}),
              page: page ?? 1,
              pageSize: pageSize ?? 12,
            });
            expect(publishedBlogHref(parsed)).toBe(href);
          }
        }
      }
    }
  });

  it('normalizes valid query parameters and strips empty search strings', () => {
    expect(readPublishedBlogQuery({})).toEqual({
      page: 1,
      pageSize: DEFAULT_BLOG_PAGE_SIZE,
    });
    expect(
      readPublishedBlogQuery({
        tag: BLOG_TAG_GUIDES_ID,
        q: '  routing guide  ',
        page: '2',
        pageSize: '9',
      }),
    ).toEqual({
      tag: BLOG_TAG_GUIDES_ID,
      q: 'routing guide',
      page: 2,
      pageSize: 9,
    });
    expect(readPublishedBlogQuery({ q: '   ', tag: '' })).toEqual({
      page: 1,
      pageSize: DEFAULT_BLOG_PAGE_SIZE,
    });
  });

  it('rejects unknown, duplicate, malformed, or out-of-range query parameters', () => {
    for (const params of [
      { unknown: '1' },
      { tag: 'not-a-uuid' },
      { tag: [BLOG_TAG_GUIDES_ID, BLOG_TAG_GUIDES_ID] },
      { page: '0' },
      { page: 'abc' },
      { pageSize: '49' },
      { q: 'a'.repeat(121) },
    ]) {
      expect(() => readPublishedBlogQuery(params)).toThrow();
    }
  });

  it('builds clean canonical blog list URLs without default parameters', () => {
    expect(publishedBlogHref({})).toBe('/blog');
    expect(publishedBlogHref({ page: 1, q: '   ', pageSize: DEFAULT_BLOG_PAGE_SIZE })).toBe(
      '/blog',
    );
    expect(publishedBlogHref({ tag: BLOG_TAG_GUIDES_ID, q: 'ai', page: 3, pageSize: 9 })).toBe(
      `/blog?tag=${BLOG_TAG_GUIDES_ID}&q=ai&page=3&pageSize=9`,
    );
  });

  it('formats valid UTC dates and returns empty string for invalid timestamps', () => {
    expect(formatBlogDate('2026-11-15T08:00:00.000Z', 'en')).toBe('Nov 15, 2026');
    expect(formatBlogDate('not-a-date', 'en')).toBe('');
  });
});

describe('blog TOC, structured data, metadata, and messages', () => {
  it('extracts only non-empty H2 and H3 headings in document order', () => {
    const content: PublicRichText = {
      version: 1,
      children: [
        { type: 'heading', level: 1, children: [{ type: 'text', text: 'Ignored H1' }] },
        { type: 'heading', level: 2, children: [{ type: 'text', text: 'First Section' }] },
        { type: 'heading', level: 2, children: [{ type: 'text', text: '   ' }] },
        { type: 'heading', level: 3, children: [{ type: 'text', text: 'Subsection' }] },
        { type: 'heading', level: 4, children: [{ type: 'text', text: 'Ignored H4' }] },
      ],
    };
    expect(extractBlogToc(content)).toEqual({
      headings: [
        { id: 'section-1', title: 'First Section', level: 2 },
        { id: 'section-2', title: 'Subsection', level: 3 },
      ],
      headingIds: {
        '1': 'section-1',
        '3': 'section-2',
      },
    });
  });

  it('serializes BlogPosting and BreadcrumbList JSON-LD and omits it in preview mode', () => {
    const { post } = createBlogDetail({ title: 'Safe <script> Title' });
    const json = serializePublishedBlogStructuredData(post, 'en', {
      origin: 'https://oneaster.ai',
      htmlLang: 'en',
      blogLabel: 'Blog',
      homeLabel: 'Home',
    });
    expect(json).not.toBeNull();
    expect(json).not.toContain('<script>');
    const parsed: unknown = JSON.parse(json ?? '{}');
    expect(parsed).toMatchObject({
      '@graph': [
        {
          '@type': 'BlogPosting',
          headline: 'Safe <script> Title',
          url: 'https://oneaster.ai/blog/oneaster-routing-guide',
        },
        { '@type': 'BreadcrumbList' },
      ],
    });
    expect(
      serializePublishedBlogStructuredData(post, 'en', {
        origin: 'https://oneaster.ai',
        htmlLang: 'en',
        blogLabel: 'Blog',
        homeLabel: 'Home',
        preview: true,
      }),
    ).toBeNull();
  });

  it('builds localized article metadata for published posts and noindex metadata for previews', () => {
    const { post } = createBlogDetail();
    const languages = [
      { code: 'en', htmlLang: 'en', label: 'English', shortLabel: 'EN', direction: 'ltr' as const },
      { code: 'zh', htmlLang: 'zh-CN', label: '中文', shortLabel: '中', direction: 'ltr' as const },
    ];
    const published = publishedBlogPostMetadata(post, 'en', {
      origin: 'https://oneaster.ai',
      languages,
    });
    expect(published.robots).toEqual({
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        'max-image-preview': 'large',
        'max-snippet': -1,
        'max-video-preview': -1,
      },
    });
    expect(published.alternates?.canonical).toBe('https://oneaster.ai/blog/oneaster-routing-guide');
    expect(published.alternates?.languages?.['zh-CN']).toBe(
      'https://oneaster.ai/zh/blog/oneaster-routing-zh',
    );
    const preview = publishedBlogPostMetadata(post, 'en', {
      origin: 'https://oneaster.ai',
      languages,
      preview: true,
    });
    expect(preview.robots).toEqual({ index: false, follow: false });
  });

  it('rejects missing blog copy and uses only the requested publication', () => {
    expect(pageMessages({}, 'blogPage')).toBeNull();
    expect(
      pageMessages({ blogPage: { ...testMessages.zh.blogPage, title: 'CMS 新文章' } }, 'blogPage')
        ?.title,
    ).toBe('CMS 新文章');
  });
});
